'use client';

import Link from 'next/link';
import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import {
  ArrowUp,
  BookMarked,
  ChevronLeft,
  ChevronRight,
  GitFork,
  LoaderCircle,
  Type,
} from 'lucide-react';
import { useIdentity } from '@/components/auth/identity-provider';
import { storageKey } from '@/lib/storage-scope';
import type {
  FictionCatalog,
  FictionMove,
  FictionSave,
  FictionSession,
  FictionTurn,
} from '@/api-client/fiction';
import {
  fiction,
  Issue,
  Loading,
  lastPathKey,
  useFictionLocale,
  usePendingRequest,
} from './common';
import { Saves } from './saves';
import styles from './fiction.module.css';

type Stream = { label: string; content: string };
type Action = { choice: number; text?: never } | { text: string; choice?: never };

function useStory(sessionId: string) {
  const [data, setData] = useState<{ catalog: FictionCatalog; session: FictionSession }>();
  const [issue, setIssue] = useState<unknown>();
  const [revision, refresh] = useState(0);
  const [stream, setStream] = useState<Stream>();
  const [failed, setFailed] = useState<FictionMove>();
  const [draft, setDraft] = useState('');
  const pending = usePendingRequest();

  useEffect(() => {
    const { signal } = (pending.current = new AbortController());
    setIssue(null);
    setData(undefined);
    setFailed(undefined);
    async function load() {
      try {
        const session = await fiction.read(sessionId, signal);
        const catalog = await fiction.catalog(session.save.language, signal);
        if (!signal.aborted) setData({ catalog, session });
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
    if (data?.session.save.headId !== save.headId) {
      refresh((n) => n + 1);
      return;
    }
    setData(
      (original) =>
        original && {
          catalog: original.catalog,
          session: { ...original.session, save },
        },
    );
  }

  const resuming = data?.session.pending;
  useEffect(() => {
    if (resuming) void advance(resuming);
  }, [resuming]);

  async function advance(action: Action | FictionMove) {
    if (pending.current || !data) return;
    const { save, turns } = data.session;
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
      const session = await fiction.advance(
        move,
        (content) => {
          if (!signal.aborted) setStream({ label, content });
        },
        signal,
      );
      if (!signal.aborted) {
        setData({ ...data, session });
        if ('text' in action) setDraft('');
        setFailed(undefined);
      }
    } catch (error) {
      if (!signal.aborted) {
        // 断网时重新挂接同一提交。只有 Pi 已明确结束且没有存档时才创建新请求。
        setFailed(
          error instanceof Error && 'code' in error && error.code === 'turn_failed'
            ? { ...move, actionId: crypto.randomUUID() }
            : move,
        );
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
  return { data, issue, changed, retry, advance, stream, draft, setDraft, renamed };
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
      sessionStorage.setItem(lastPathKey(save), save.id);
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

export function FictionReader({ sessionId }: { sessionId: string }) {
  const { say } = useFictionLocale();
  const { user, enabled } = useIdentity();
  const { data, issue, changed, retry, advance, stream, draft, setDraft, renamed } =
    useStory(sessionId);
  const [modal, setModal] = useState<{ from?: FictionTurn }>();
  const [font, setFont] = useState(0);
  const save = data?.session.save;
  const story = data?.catalog.stories.find((story) => story.id === save?.storyId);
  const { head, incoming } = usePosition(save, !!stream);
  const latest = data?.session.turns.at(-1);
  const busy = !!stream;
  const title = story?.title ?? say('互动小说', 'Interactive fiction');
  return (
    <main className={styles.reader}>
      <header className={styles.header}>
        <Link
          className={styles.iconButton}
          href={save ? '/fiction?language=' + save.language : '/fiction'}
          aria-label={say('返回互动小说', 'Back to fiction')}
        >
          <ChevronLeft size={23} />
        </Link>
        <div className="min-w-0 flex-1 text-center">
          <h1 className="truncate font-serif text-lg font-semibold">{title}</h1>
          {save && <p className="truncate text-xs opacity-70">{save.name}</p>}
        </div>
        <button
          className={styles.iconButton}
          onClick={() => setFont((value) => (value + 1) % 3)}
          aria-label={say('切换字号', 'Change font size')}
        >
          <Type size={18 + 2 * font} />
        </button>
        <button
          className={styles.iconButton}
          disabled={!data || busy}
          onClick={() => setModal({})}
          aria-label={say('分支存档', 'Saved storylines')}
        >
          <BookMarked size={20} />
        </button>
      </header>
      <div className={styles.column}>
        {!data && (issue ? <Issue error={issue} retry={retry} /> : <Loading />)}
        {data && save && latest && (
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
              {data.session.turns.map((turn) => (
                <section key={turn.id} ref={turn === latest ? head : undefined}>
                  {turn.action && <p className={styles.action}>{turn.action}</p>}
                  <div className={styles.prose}>{turn.content}</div>
                  {!turn.ending && (
                    <div className={styles.branch}>
                      <button
                        className={styles.textButton}
                        onClick={() => setModal({ from: turn })}
                        disabled={busy}
                      >
                        <GitFork size={15} />
                        {turn === latest
                          ? say('另存为新分支', 'Save a new branch')
                          : say('从这里重新选择', 'Try a different choice')}
                      </button>
                    </div>
                  )}
                </section>
              ))}
              {stream && (
                <section ref={incoming} className={styles.incoming}>
                  <p className={styles.action}>{stream.label}</p>
                  <div className={styles.prose}>{stream.content}</div>
                  <p role="status" className={styles.status}>
                    <LoaderCircle className="animate-spin" size={16} />
                    {say('正在续写…', 'Writing the next passage…')}
                  </p>
                </section>
              )}
            </article>
            {!!issue && <Issue error={issue} retry={retry} />}
            {!busy &&
              !changed &&
              (save.ended ? (
                <div className="my-10 text-center">
                  <h2 className="mb-6 font-serif text-xl">
                    {latest.ending || say('全篇完', 'The end')}
                  </h2>
                  <button className={styles.primary} onClick={() => setModal({})}>
                    {say('切换存档或从头开始', 'Switch paths or start over')}
                  </button>
                </div>
              ) : data.catalog.canGenerate ? (
                <>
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
                      void advance({ text: draft.trim() });
                    }}
                  >
                    <textarea
                      rows={2}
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
                      aria-label={say('自由行动', 'Your own action')}
                      placeholder={say('写下你想做的事…', 'What would you do?')}
                    />
                    <button
                      className={styles.send}
                      disabled={!draft.trim()}
                      aria-label={say('发送', 'Send')}
                    >
                      <ArrowUp size={21} />
                    </button>
                  </form>
                </>
              ) : enabled && !user ? (
                <Link
                  className={styles.primary}
                  href={
                    '/login?returnTo=' + encodeURIComponent('/fiction?language=' + save.language)
                  }
                >
                  {say('登录后继续故事', 'Sign in to continue')}
                </Link>
              ) : (
                <p>
                  {say(
                    '续写服务暂不可用，请稍后再来。',
                    'Story generation is currently unavailable.',
                  )}
                </p>
              ))}
            {modal && (
              <Saves
                current={save}
                saves={[
                  save,
                  ...data.catalog.saves.filter(
                    (item) =>
                      item.id !== save.id &&
                      item.storyId === save.storyId &&
                      item.language === save.language,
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
