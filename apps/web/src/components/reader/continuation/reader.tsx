'use client';

import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { continuationDirection, naturalPrompt } from '@/api-client/fiction';
import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import {
  Sparkles,
  ArrowUp,
  BookMarked,
  ChevronLeft,
  ChevronRight,
  GitFork,
  LoaderCircle,
  Type,
} from 'lucide-react';
import { useI18n } from '@/lib/i18n/provider';
import { useIdentity } from '@/components/auth/identity-provider';
import { storageKey } from '@/lib/storage-scope';
import { loadSettings } from '@/lib/storage';
import type { FictionMove, FictionSave, FictionSession, FictionTurn } from '@/api-client/fiction';
import {
  fiction,
  Issue,
  Loading,
  lastPathKey,
  savePath,
  storyPath,
  storyShelfPath,
  continuationPath,
  originalPath,
  retryMove,
  useSaveList,
  usePendingRequest,
} from './common';
import { Saves } from './saves';
import styles from './continuation.module.css';

type Stream = { label: string; content: string };
type Action = { choice: number; text?: never } | { text: string; choice?: never };

function useSession(sessionId: string) {
  const [session, setSession] = useState<FictionSession>();
  const [issue, setIssue] = useState<unknown>();
  const [revision, refresh] = useState(0);
  const [stream, setStream] = useState<Stream>();
  const [failed, setFailed] = useState<FictionMove>();
  const [draft, setDraft] = useState('');
  const pending = usePendingRequest();

  useEffect(() => {
    const { signal } = (pending.current = new AbortController());
    setIssue(null);
    setSession(undefined);
    setFailed(undefined);
    async function load() {
      try {
        const session = await fiction.read(sessionId, signal);
        if (!signal.aborted) setSession(session);
      } catch (error) {
        if (!signal.aborted) setIssue(error);
      } finally {
        if (!signal.aborted) pending.current = null;
      }
    }
    void load();
    return () => pending.current?.abort();
  }, [sessionId, revision, pending]);

  function renamed(save: FictionSave) {
    if (session?.save.headId !== save.headId) {
      refresh((n) => n + 1);
      return;
    }
    setSession((current) => current && { ...current, save });
  }

  async function advance(action: Action | FictionMove) {
    if (pending.current || !session) return;
    const { save, turns } = session;
    const last = turns[turns.length - 1];
    const label = action.choice !== undefined ? last.choices[action.choice] : action.text.trim();
    if (!label || save.ended) return;
    const controller = new AbortController();
    pending.current = controller;
    const { signal } = controller;
    const same =
      failed &&
      (action.choice !== undefined ? failed.choice === action.choice : failed.text === label);
    const move: FictionMove =
      'actionId' in action
        ? action
        : same
          ? failed
          : {
              sessionId,
              headId: save.headId,
              actionId: crypto.randomUUID(),
              ...action,
            };
    setIssue(null);
    setStream({ label, content: '' });
    try {
      const result = await fiction.advance(
        move,
        (content) => {
          if (!signal.aborted) setStream({ label, content });
        },
        signal,
      );
      if (!signal.aborted) {
        setSession(result);
        if ('text' in action) setDraft('');
        setFailed(undefined);
      }
    } catch (error) {
      if (!signal.aborted) {
        setFailed(retryMove(move, error));
        setIssue(error);
      }
    } finally {
      if (!signal.aborted) {
        setStream(undefined);
        pending.current = null;
      }
    }
  }

  const changed =
    !!issue && typeof issue === 'object' && 'code' in issue && issue.code === 'story_changed';
  function retry() {
    if (changed || !failed) refresh((n) => n + 1);
    else void advance(failed);
  }
  return { session, issue, changed, retry, advance, stream, draft, setDraft, renamed };
}

function usePosition(save: FictionSave | undefined, streaming: boolean) {
  const head = useRef<HTMLElement>(null);
  const incoming = useRef<HTMLElement>(null);
  const id = save?.id;
  const headId = save?.headId;
  const hasTurns = !!save?.number;
  const last = useRef(headId);
  last.current = headId;
  const restored = useRef(false);

  useLayoutEffect(() => {
    if (!save) {
      restored.current = false;
      return;
    }
    if (restored.current) return;
    restored.current = true;
    try {
      if (!save.source) sessionStorage.setItem(lastPathKey(save), save.id);
      const offset = sessionStorage.getItem(storageKey('fiction-position:' + id + ':' + headId));
      if (offset !== null) {
        window.scrollTo({ top: Number(offset) });
        return;
      }
    } catch (error) {
      console.error('fiction.restorePosition', error);
    }
    if (hasTurns) head.current?.scrollIntoView({ block: 'start' });
    else window.scrollTo({ top: 0 });
  }, [save, id, headId, hasTurns]);

  useLayoutEffect(() => {
    if (streaming) incoming.current?.scrollIntoView({ block: 'start' });
  }, [streaming]);

  useLayoutEffect(() => {
    if (!id) return;
    function store() {
      if (!last.current) return;
      try {
        sessionStorage.setItem(
          storageKey('fiction-position:' + id + ':' + last.current),
          String(window.scrollY),
        );
      } catch (error) {
        console.error('fiction.storePosition', error);
      }
    }
    window.addEventListener('pagehide', store);
    return () => {
      store();
      window.removeEventListener('pagehide', store);
    };
  }, [id]);
  return { head, incoming };
}

export function SessionReader({
  sessionId,
  mode,
}: {
  sessionId: string;
  mode: 'story' | 'continuation';
}) {
  const router = useRouter();
  const { t } = useI18n();
  const { user, enabled } = useIdentity();
  const { session, issue, changed, retry, advance, stream, draft, setDraft, renamed } =
    useSession(sessionId);
  const [modal, setModal] = useState<{ from?: FictionTurn }>();
  const [font, setFont] = useState(0);
  useEffect(() => {
    document.documentElement.dataset.theme = loadSettings().theme;
  }, []);
  const save = session?.save;
  const interactive = save ? !save.source : mode === 'story';
  const list = useSaveList({
    bookId: save?.source?.bookId,
    storyLanguage: interactive ? save?.language : undefined,
    enabled: !!save,
  });
  const story =
    list.data?.saves.find((item) => item.id === save?.id)?.story ??
    list.data?.stories?.find((item) => item.id === save?.storyId);
  const sectionTitle = interactive ? t('互动小说') : t('AI 续写');
  const savesTitle = interactive ? t('我的故事线') : t('续写存档');
  const prompt = interactive ? t('你想怎么做？') : t('续写方向（可选）');
  const showAction = (action: string | null) =>
    interactive ? action : continuationDirection(action);
  useEffect(() => {
    if (save && interactive !== (mode === 'story')) router.replace(savePath(save));
  }, [save, interactive, mode, router]);
  // The cover is part of the story catalog. Restore scrolling after it occupies its space.
  const waitingForCover = interactive && !list.data && !list.issue;
  const { head, incoming } = usePosition(waitingForCover ? undefined : save, !!stream);
  const latest = session?.turns.at(-1);
  const unfinished = session?.pending;
  const busy = !!stream;
  const returnTo = interactive ? storyPath(sessionId) : continuationPath(sessionId);
  const shelf = interactive ? (save ? storyShelfPath(save.language) : '/fiction') : '/library';
  const back = save?.source ? originalPath(save.source) : shelf;
  const shelfLabel = interactive ? t('返回互动小说') : t('返回书架');
  const backLabel = save?.source ? t('回到原文') : shelfLabel;

  return (
    <main className={styles.reader}>
      <header className={styles.header}>
        <Link className={styles.iconButton} href={back} aria-label={backLabel} title={backLabel}>
          <ChevronLeft size={23} className="rtl:rotate-180" />
        </Link>
        <div className="min-w-0 flex-1 text-center">
          <h1 className="truncate font-serif text-lg font-semibold" dir="auto">
            {save?.title || sectionTitle}
          </h1>
          {save && (
            <p className="truncate text-xs opacity-70">
              {sectionTitle} · {save.name}
            </p>
          )}
        </div>
        <button
          className={styles.iconButton}
          onClick={() => setFont((value) => (value + 1) % 3)}
          aria-label={t('字号')}
        >
          <Type size={18 + 2 * font} />
        </button>
        <button
          className={styles.iconButton}
          disabled={!session || busy}
          onClick={() => setModal({})}
          aria-label={savesTitle}
          title={savesTitle}
        >
          <BookMarked size={20} />
        </button>
      </header>
      <div className={styles.column}>
        {!session &&
          (issue ? <Issue error={issue} retry={retry} returnTo={returnTo} /> : <Loading />)}
        {session && save && latest && (
          <>
            <article lang={save.language} dir="ltr" className={styles.article} data-size={font}>
              {story?.cover && (
                <img
                  src={story.cover}
                  className={styles.frontispiece}
                  width={960}
                  height={640}
                  alt=""
                />
              )}
              {session.turns.map((turn) => (
                <section key={turn.id} ref={turn === latest ? head : undefined}>
                  {save.source && turn.number === 0 ? (
                    <details className="text-base">
                      <summary className="cursor-pointer text-sm" dir="auto">
                        {t('原文')} · {save.source.chapterTitle}
                      </summary>
                      <div dir="auto" className={styles.prose}>
                        {turn.content}
                      </div>
                    </details>
                  ) : (
                    <>
                      {showAction(turn.action) && (
                        <p dir="auto" className={styles.action}>
                          {turn.action}
                        </p>
                      )}
                      <div className={styles.prose}>{turn.content}</div>
                    </>
                  )}
                  {!turn.ending && (
                    <div className={styles.branch}>
                      <button
                        className={styles.textButton}
                        onClick={() => setModal({ from: turn })}
                        disabled={busy}
                      >
                        <GitFork size={15} />
                        {t('从这里创建分支')}
                      </button>
                    </div>
                  )}
                </section>
              ))}
              {stream && (
                <section ref={incoming} className={styles.incoming}>
                  {showAction(stream.label) && (
                    <p dir="auto" className={styles.action}>
                      {stream.label}
                    </p>
                  )}
                  <div className={styles.prose}>{stream.content}</div>
                  <p role="status" className={styles.status}>
                    <LoaderCircle className="animate-spin" size={16} />
                    {interactive ? t('故事正在展开…') : t('正在续写…')}
                  </p>
                </section>
              )}
            </article>
            {!!issue && (
              <Issue
                error={issue}
                retry={unfinished && !changed ? undefined : retry}
                returnTo={returnTo}
              />
            )}
            {!busy &&
              !changed &&
              (save.ended ? (
                <div className="my-10 text-center">
                  <h2 className="mb-6 font-serif text-xl">{latest.ending || t('已完结')}</h2>
                  <button className={styles.primary} onClick={() => setModal({})}>
                    {savesTitle}
                  </button>
                </div>
              ) : list.issue ? (
                <Issue error={list.issue} retry={list.retry} returnTo={returnTo} />
              ) : !list.data ? (
                <Loading />
              ) : list.data.canGenerate && unfinished ? (
                <button
                  className={styles.primary}
                  onClick={() => (issue ? retry() : void advance(unfinished))}
                >
                  {interactive ? t('继续阅读') : t('继续未完成的续写')}
                </button>
              ) : list.data.canGenerate ? (
                <>
                  <p className="mb-4 text-xs leading-5 text-muted-foreground">
                    {interactive
                      ? t('如启用计费，开启故事和每次行动可能消耗积分。')
                      : t('如启用计费，创建存档和每次续写可能消耗积分。')}
                  </p>
                  <div className={styles.choices} lang={save.language} dir="ltr">
                    {latest.choices.map((choice, index) => (
                      <button
                        key={index}
                        className={styles.choice}
                        onClick={() => void advance({ choice: index })}
                      >
                        <span>{choice}</span>
                        <ChevronRight size={17} />
                      </button>
                    ))}
                  </div>
                  <form
                    className={styles.compose}
                    onSubmit={(event) => {
                      event.preventDefault();
                      if (interactive && !draft.trim()) return;
                      void advance({ text: draft.trim() || naturalPrompt(save.language) });
                    }}
                  >
                    <textarea
                      rows={2}
                      dir="auto"
                      value={draft}
                      onChange={(event) => setDraft(event.target.value)}
                      onKeyDown={(event) => {
                        if (
                          event.key === 'Enter' &&
                          (event.ctrlKey || event.metaKey) &&
                          !event.nativeEvent.isComposing
                        ) {
                          event.preventDefault();
                          event.currentTarget.form?.requestSubmit();
                        }
                      }}
                      aria-label={prompt}
                      placeholder={prompt}
                    />
                    {interactive ? (
                      <button
                        className={styles.primary}
                        disabled={!draft.trim()}
                        aria-label={t('提交行动')}
                      >
                        <ArrowUp size={19} />
                      </button>
                    ) : (
                      <button className={styles.primary}>
                        <Sparkles size={16} />
                        {draft.trim() ? t('按提示续写') : t('自然续写')}
                      </button>
                    )}
                  </form>
                </>
              ) : enabled && !user ? (
                <Link
                  className={styles.primary}
                  href={'/login?returnTo=' + encodeURIComponent(returnTo)}
                >
                  {interactive ? t('登录后继续故事') : t('登录后使用 AI 续写')}
                </Link>
              ) : (
                <p>{t('AI 服务暂时不可用，仍可继续本地阅读。')}</p>
              ))}
            <nav className="mt-6 flex flex-wrap justify-between gap-3">
              {save.source && (
                <Link href={back} className={styles.textButton}>
                  {backLabel}
                </Link>
              )}
              <Link href={shelf} className={styles.textButton}>
                {shelfLabel}
              </Link>
            </nav>
            {modal && (
              <Saves
                current={save}
                canRestart={!!story?.published}
                saves={[
                  save,
                  ...(list.data?.saves || []).filter(
                    (item) =>
                      item.id !== save.id &&
                      (save.source
                        ? item.source?.bookId === save.source.bookId
                        : !item.source &&
                          item.storyId === save.storyId &&
                          item.language === save.language),
                  ),
                ]}
                from={modal.from}
                close={() => setModal(undefined)}
                renamed={renamed}
              />
            )}
          </>
        )}
      </div>
    </main>
  );
}
