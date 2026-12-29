import { translationBilling } from '@/api-client/billing-events';
import { useCallback, useEffect, useRef, useState, useSyncExternalStore } from 'react';
import { AppState } from 'react-native';
import {
  effectiveBookLanguage,
  sameReadingLanguage,
  type Book,
  type Position,
  type TranslationEdition,
} from '@/reading';
import { useLibrary } from '../library-context';
import { useApp } from '../context';
import { apiOrigin } from '../adapters/api';
import { useAccount } from '../adapters/account';
import { isGuestLimit } from '../adapters/billing-identity';
import { bookTranslationSession } from '../adapters/book-translation';
import {
  cachedBookTranslations,
  cachedBookTranslationDisplay,
  refreshBookTranslations,
  subscribeTranslationDisplay,
  translationDisplaySnapshot,
  type SavedTranslations,
} from '../adapters/translation-display';

const emptySaved: SavedTranslations = {};
const emptyTranslations: Record<string, string> = {};
type Status = 'idle' | 'loading' | 'offline' | 'error' | 'guest_limit';
type Work = {
  scope: string;
  status: Status;
  failed: boolean;
  progress: { completed: number; total: number } | null;
};

/**
 * Single-writer durable translation hook:
 * The server worker owns chapter translation. Guests opt into one chapter at a time.
 * No concurrent fast-lane double-write competes with the worker.
 */
export function useChapterTranslation(
  book: Book,
  initial: SavedTranslations = emptySaved,
  position: Pick<Position, 'chapter' | 'paragraph' | 'farthest'>,
  options: {
    language?: string;
    initialKeys?: SavedTranslations;
    active?: boolean;
  } = {},
) {
  const { preferences } = useApp();
  const lease = useLibrary();
  const account = useAccount();
  const language = options.language || preferences.language;
  const active = options.active !== false;
  const sameLanguage = sameReadingLanguage(effectiveBookLanguage(book), language);
  const scope = JSON.stringify([
    lease.handle.key,
    lease.epoch,
    book.id,
    language,
    account.revision,
    account.session ? null : position.chapter,
  ]);
  const current = useRef({ scope, chapter: position.chapter });
  current.current = { scope, chapter: position.chapter };
  const initialOwner = useRef({ lease, bookId: book.id });
  useSyncExternalStore(
    subscribeTranslationDisplay,
    translationDisplaySnapshot,
    translationDisplaySnapshot,
  );
  const [load, setLoad] = useState({ scope, loading: true, error: false });
  const [work, setWork] = useState<Work>({
    scope,
    status: sameLanguage || !active ? 'idle' : 'loading',
    progress: null,
    failed: false,
  });
  const billing = useRef(translationBilling());
  const retryRequest = useRef<(() => void) | null>(null);
  const updatePriority = useRef<(() => void) | null>(null);
  const saved =
    cachedBookTranslations(lease.handle, book.id) ||
    (initialOwner.current.lease === lease && initialOwner.current.bookId === book.id
      ? initial
      : emptySaved);
  const savedKeys =
    cachedBookTranslationDisplay(lease.handle, book.id)?.keys ||
    (initialOwner.current.lease === lease && initialOwner.current.bookId === book.id
      ? options.initialKeys || emptySaved
      : emptySaved);
  const savedRef = useRef(saved);
  savedRef.current = saved;

  const refresh = useCallback(async () => {
    if (!lease.isCurrent()) return null;
    try {
      const result = await refreshBookTranslations(lease.handle, book.id);
      if (lease.isCurrent() && current.current.scope === scope)
        setLoad({ scope, loading: false, error: false });
      return result;
    } catch (error) {
      console.error(
        'Saved translation display could not be loaded',
        { libraryKey: lease.handle.key, bookId: book.id },
        error,
      );
      if (lease.isCurrent() && current.current.scope === scope)
        setLoad({ scope, loading: false, error: true });
      return null;
    }
  }, [lease, book.id, scope]);

  useEffect(() => {
    void refresh();
  }, [refresh]);

  // Pull newly completed paragraphs until the requested chapter is ready.
  useEffect(() => {
    if (!active || sameLanguage) {
      setWork({ scope, status: 'idle', progress: null, failed: false });
      return;
    }
    if (account.loading || account.busy) return;
    const controller = new AbortController();
    let disposed = false;
    let foreground = AppState.currentState !== 'background' && AppState.currentState !== 'inactive';
    let running = false;
    let blocked = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let action: 'ensure' | 'retry' | null = 'ensure';
    let lastChapter = -1;
    let edition: TranslationEdition | null = null;
    const owns = () => !disposed && lease.isCurrent() && current.current.scope === scope;
    const session = bookTranslationSession(lease, book, apiOrigin, language, {
      signal: controller.signal,
      isCurrent: owns,
    });
    function publish(status: Status) {
      if (owns())
        setWork({
          scope,
          status,
          progress: edition?.progress || null,
          failed: status === 'error',
        });
    }
    function schedule(delay: number) {
      if (timer) clearTimeout(timer);
      if (owns() && foreground) timer = setTimeout(() => void poll(), delay);
    }
    async function poll() {
      if (!owns() || !foreground || running || blocked) return;
      running = true;
      let delay: number | null = 2000;
      try {
        const chapter = current.current.chapter;
        const requested = action || (chapter !== lastChapter ? 'ensure' : null);
        action = null;
        try {
          edition = requested ? await session.ensure(chapter, requested) : await session.read();
        } catch (error) {
          action ||= requested;
          throw error;
        }
        if (!owns()) return;
        lastChapter = chapter;
        const activeChapter = edition?.chapters.find((c) => c.index === chapter);
        if (activeChapter?.error === 'guest_limit' || activeChapter?.error === 'login_required') {
          blocked = true;
          delay = null;
          publish(activeChapter.error === 'guest_limit' ? 'guest_limit' : 'error');
          return;
        }
        const payment = account.session && billing.current.observe(scope, edition);
        const chapterStatus: Status =
          activeChapter?.state === 'ready'
            ? 'idle'
            : activeChapter?.state === 'error'
              ? 'error'
              : edition?.state === 'ready'
                ? 'idle'
                : edition?.state === 'error'
                  ? 'error'
                  : 'loading';
        publish(payment ? 'error' : chapterStatus);
        if (edition) await session.download(edition, current.current.chapter);
        if (!owns()) return;
        await refresh();
        const awaitingFirstScreen =
          activeChapter &&
          activeChapter.state !== 'ready' &&
          activeChapter.state !== 'error' &&
          activeChapter.completedChunks === 0;
        delay =
          (edition?.state === 'ready' || !account.session) && chapterStatus === 'idle'
            ? null
            : awaitingFirstScreen
              ? 800
              : 2000;
      } catch (error) {
        if (!owns()) return;
        if (isGuestLimit(error) || (error as { status?: number })?.status === 403) {
          blocked = true;
          delay = null;
          publish(isGuestLimit(error) ? 'guest_limit' : 'error');
          return;
        }
        console.error(
          'Background book translation could not be synchronized',
          { bookId: book.id, language },
          error,
        );
        const status = (error as { status?: number }).status;
        const name = error instanceof Error ? error.name : '';
        publish(!status && (name === 'TypeError' || name === 'AbortError') ? 'offline' : 'error');
        delay = billing.current.reject(scope, error) ? null : 15000;
      } finally {
        running = false;
        if (delay !== null) schedule(delay);
      }
    }
    retryRequest.current = () => {
      blocked = false;
      billing.current.reset();
      action = 'retry';
      publish('loading');
      schedule(0);
    };
    updatePriority.current = () => schedule(0);
    const subscription = AppState.addEventListener('change', (state) => {
      foreground = state === 'active';
      if (foreground) {
        void refresh();
        schedule(0);
      } else if (timer) clearTimeout(timer);
    });
    void poll();
    return () => {
      disposed = true;
      if (timer) clearTimeout(timer);
      subscription.remove();
      retryRequest.current = null;
      updatePriority.current = null;
      controller.abort();
    };
  }, [active, scope, sameLanguage, account.loading, account.busy, account.session, book, language, lease, refresh]);

  useEffect(() => {
    if (active) updatePriority.current?.();
  }, [active, position.chapter]);

  // On-demand single-paragraph translation (used in Original mode via "译这段").
  const translateParagraph = useCallback(
    async (chapterIndex: number, paragraphId: string): Promise<string | null> => {
      const existing = savedRef.current[language]?.[paragraphId];
      if (existing?.trim()) return existing;
      if (account.busy || account.loading || sameLanguage) return null;
      const controller = new AbortController();
      const owns = () => lease.isCurrent() && current.current.scope === scope;
      const session = bookTranslationSession(lease, book, apiOrigin, language, {
        signal: controller.signal,
        isCurrent: owns,
      });
      const result = await session.translateVisible(chapterIndex, [paragraphId]);
      if (owns()) await refresh();
      return result[paragraphId] || null;
    },
    [account.busy, account.loading, sameLanguage, lease, book, language, scope, refresh],
  );

  const scoped = work.scope === scope;
  const loadError = load.scope === scope && load.error;
  const currentSaved = saved[language] || emptyTranslations;
  const currentKeys = savedKeys[language] || emptyTranslations;

  return {
    saved,
    savedKeys,
    translations: currentSaved,
    translationKeys: currentKeys,
    sameLanguage,
    loadError,
    status: sameLanguage || !active ? ('idle' as const) : scoped ? work.status : ('loading' as const),
    progress: scoped ? work.progress : null,
    canRetry: !sameLanguage && scoped && (work.status === 'error' || work.status === 'guest_limit'),
    retry: () => retryRequest.current?.(),
    refresh,
    translateParagraph,
  };
}
