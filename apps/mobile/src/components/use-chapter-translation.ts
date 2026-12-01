import { useCallback, useEffect, useRef, useState, useSyncExternalStore } from 'react';
import { AppState } from 'react-native';
import {
  effectiveBookLanguage,
  sameReadingLanguage,
  type Book,
  type Position,
  type TranslationEdition,
} from '@bypage/reading-core';
import { useLibrary } from '../library-context';
import { useApp } from '../context';
import { apiOrigin } from '../adapters/api';
import { useAccount } from '../adapters/account';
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
type Status = 'idle' | 'loading' | 'offline' | 'error' | 'signin';
type Work = {
  scope: string;
  status: Status;
  failed: boolean;
  progress: { completed: number; total: number } | null;
};

/**
 * Sightline-first translation hook:
 * 1) Immediately translates missing visible paragraphs on the current page.
 * 2) Runs the durable server whole-book job in the background on the same table.
 */
export function useChapterTranslation(
  book: Book,
  initial: SavedTranslations = emptySaved,
  position: Pick<Position, 'chapter' | 'paragraph' | 'farthest'>,
  options: {
    language?: string;
    initialKeys?: SavedTranslations;
    visibleParagraphs?: string[];
    active?: boolean;
  } = {},
) {
  const { preferences } = useApp();
  const lease = useLibrary();
  const account = useAccount();
  const language = options.language || preferences.language;
  const active = options.active !== false;
  const visibleIds = options.visibleParagraphs || [];
  const visibleSignature = visibleIds.join(',');
  const sameLanguage = sameReadingLanguage(effectiveBookLanguage(book), language);
  const scope = JSON.stringify([
    lease.handle.key,
    lease.epoch,
    book.id,
    language,
    account.revision,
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
    status:
      sameLanguage || !active
        ? 'idle'
        : !account.loading && !account.session
          ? 'signin'
          : 'loading',
    progress: null,
    failed: false,
  });
  const retryRequest = useRef<(() => void) | null>(null);
  const updatePriority = useRef<(() => void) | null>(null);
  const visibleInFlight = useRef(new Set<string>());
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

  // Fast lane: immediately translate missing visible paragraphs on the active screen.
  useEffect(() => {
    if (!active || sameLanguage || account.loading || account.busy || !account.session) return;
    const chapter = book.chapters[position.chapter];
    if (!chapter) return;
    const existing = savedRef.current[language] || emptyTranslations;
    const chapterIds = new Set(chapter.paragraphs.map((p) => p.id));
    const candidates = (visibleIds.length ? visibleIds : [position.paragraph])
      .filter((id) => {
        if (!id || !chapterIds.has(id) || existing[id]?.trim()) return false;
        const p = chapter.paragraphs.find((item) => item.id === id);
        return Boolean(p?.text.trim()) && !visibleInFlight.current.has(`${scope}:${id}`);
      })
      .slice(0, 4);
    if (!candidates.length) return;

    const controller = new AbortController();
    const owns = () => !controller.signal.aborted && lease.isCurrent() && current.current.scope === scope;
    const session = bookTranslationSession(lease, book, apiOrigin, language, {
      signal: controller.signal,
      isCurrent: owns,
    });
    for (const id of candidates) visibleInFlight.current.add(`${scope}:${id}`);
    void session
      .translateVisible(position.chapter, candidates)
      .then(async () => {
        if (owns()) await refresh();
      })
      .catch(() => {
        // The background durable job will retry and report any persistent error.
      })
      .finally(() => {
        for (const id of candidates) visibleInFlight.current.delete(`${scope}:${id}`);
      });
    return () => {
      controller.abort();
    };
  }, [
    active,
    sameLanguage,
    account.loading,
    account.busy,
    account.session,
    book,
    position.chapter,
    position.paragraph,
    visibleSignature,
    language,
    scope,
    lease,
    refresh,
  ]);

  // Background durable job: ensures the chapter and subsequent chapters continue populating.
  useEffect(() => {
    if (!active || sameLanguage) {
      setWork({ scope, status: 'idle', progress: null, failed: false });
      return;
    }
    if (account.loading || account.busy) return;
    if (!account.session) {
      setWork({ scope, status: 'signin', progress: null, failed: false });
      return;
    }
    const controller = new AbortController();
    let disposed = false;
    let foreground = AppState.currentState !== 'background' && AppState.currentState !== 'inactive';
    let running = false;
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
          failed: edition?.state === 'error',
        });
    }
    function schedule(delay: number) {
      if (timer) clearTimeout(timer);
      if (owns() && foreground) timer = setTimeout(() => void poll(), delay);
    }
    async function poll() {
      if (!owns() || !foreground || running) return;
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
        publish(
          edition?.state === 'ready' ? 'idle' : edition?.state === 'error' ? 'error' : 'loading',
        );
        if (edition) await session.download(edition, current.current.chapter);
        if (!owns()) return;
        await refresh();
        delay = edition?.state === 'ready' ? null : 2000;
      } catch (error) {
        if (!owns()) return;
        console.error(
          'Background book translation could not be synchronized',
          { bookId: book.id, language },
          error,
        );
        const status = (error as { status?: number }).status;
        const name = error instanceof Error ? error.name : '';
        publish(!status && (name === 'TypeError' || name === 'AbortError') ? 'offline' : 'error');
        delay = 15000;
      } finally {
        running = false;
        if (delay !== null) schedule(delay);
      }
    }
    retryRequest.current = () => {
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
      if (!account.session || sameLanguage) return null;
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
    [account.session, sameLanguage, lease, book, language, scope, refresh],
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
    canRetry: Boolean(account.session && !sameLanguage && (scoped ? work.status === 'error' : false)),
    retry: () => retryRequest.current?.(),
    refresh,
    translateParagraph,
  };
}
