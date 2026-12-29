'use client';

import { useEffect, useRef, useState } from 'react';
import Link from 'next/link';
import { ChevronRight, LoaderCircle } from 'lucide-react';
import { useI18n } from '@/lib/i18n/provider';
import { storageKey, storageUserId } from '@/lib/storage-scope';
import {
  createFictionClient,
  saveRequests,
  type FictionSave,
  type ContinuationLibrary,
  type FictionMove,
} from '@/api-client/fiction';

export const fiction = createFictionClient(
  (path, init) => {
    const headers = new Headers(init.headers);
    if (init.method === 'POST' && !headers.has('Idempotency-Key'))
      headers.set('Idempotency-Key', crypto.randomUUID());
    const user = storageUserId();
    if (user) {
      headers.set('X-Reader-User', user);
    } else {
      const key = storageKey('leafread:fiction-guest');
      let guest = localStorage.getItem(key);
      if (!guest) {
        guest = crypto.randomUUID();
        localStorage.setItem(key, guest);
      }
      headers.set('X-Fiction-Guest', guest);
    }
    return fetch(path, {
      ...init,
      headers,
      credentials: 'same-origin',
      redirect: 'error',
      cache: 'no-store',
    });
  },
  saveRequests(
    () => crypto.randomUUID(),
    () => storageUserId() ?? 'guest',
  ),
);

export const readerPath = (id: string) => '/library?continuation=' + encodeURIComponent(id);
export const originalPath = (source: NonNullable<FictionSave['source']>) =>
  '/read/' + encodeURIComponent(source.bookId) + '?at=' + encodeURIComponent(source.paragraphId);

export function retryMove(move: FictionMove, error: unknown): FictionMove {
  // Retry a dropped connection with the same action. A confirmed failure needs a new action.
  return error instanceof Error && 'code' in error && error.code === 'turn_failed'
    ? { ...move, actionId: crypto.randomUUID() }
    : move;
}

export function usePendingRequest() {
  const pending = useRef<AbortController | null>(null);
  useEffect(
    () => () => {
      pending.current?.abort();
      pending.current = null;
    },
    [],
  );
  return pending;
}

export function useContinuations(bookId?: string, enabled = true) {
  const [data, setData] = useState<ContinuationLibrary>();
  const [issue, setIssue] = useState<unknown>();
  const [revision, setRevision] = useState(0);
  useEffect(() => {
    if (!enabled) return;
    const controller = new AbortController();
    const { signal } = controller;
    setData(undefined);
    setIssue(undefined);
    fiction
      .continuations(bookId, signal)
      .then((result) => {
        if (!signal.aborted) setData(result);
      })
      .catch((error) => {
        if (!signal.aborted) setIssue(error);
      });
    return () => controller.abort();
  }, [bookId, enabled, revision]);
  return { data, issue, retry: () => setRevision((n) => n + 1) };
}

export function Loading() {
  const { t } = useI18n();
  return (
    <div className="flex min-h-24 items-center justify-center gap-3 text-sm" role="status">
      <LoaderCircle className="animate-spin" size={18} />
      {t('正在读取…')}
    </div>
  );
}

export function Issue({
  error,
  retry,
  returnTo,
}: {
  error: unknown;
  retry?: () => void;
  returnTo: string;
}) {
  const { t } = useI18n();
  const code = error && typeof error === 'object' && 'code' in error ? error.code : '';
  return (
    <div
      role="alert"
      className="my-4 flex flex-wrap items-center gap-x-4 gap-y-1 text-sm text-destructive"
    >
      {code === 'login_required' ? (
        <Link
          className="inline-flex min-h-11 items-center gap-2 underline"
          href={'/login?returnTo=' + encodeURIComponent(returnTo)}
        >
          {t('登录后使用 AI 续写')}
        </Link>
      ) : (
        <>
          {code === 'story_changed'
            ? t('存档已更新，请重新打开。')
            : code === 'story_busy'
              ? t('正在续写…')
              : error instanceof Error && code
                ? error.message
                : t('请求失败，请重试。')}
          {retry && (
            <button className="min-h-11 underline" type="button" onClick={retry}>
              {t('重试')}
            </button>
          )}
        </>
      )}
    </div>
  );
}

export function HistoryRows({ saves }: { saves: FictionSave[] }) {
  const { date } = useI18n();
  return saves.map((save) => (
    <Link
      key={save.id}
      className="flex min-w-0 items-center gap-4 border-b py-4 text-sm last:border-b-0 hover:text-primary"
      href={readerPath(save.id)}
    >
      <div className="min-w-0 flex-1">
        <p className="truncate font-medium" dir="auto">
          {save.title} · {save.name}
        </p>
        <p className="mt-1 truncate text-muted-foreground" dir="auto">
          {save.preview || save.source?.chapterTitle}
        </p>
        <p className="mt-1 text-xs text-muted-foreground">
          {date(save.updatedAt, { dateStyle: 'medium', timeStyle: 'short' })}
        </p>
      </div>
      <ChevronRight size={18} className="rtl:rotate-180" />
    </Link>
  ));
}

export function ContinuationHistory() {
  const { t } = useI18n();
  const { data, issue, retry } = useContinuations();
  if (issue) return <Issue error={issue} retry={retry} returnTo="/library" />;
  if (!data) return <Loading />;
  return data.saves.length ? (
    <HistoryRows saves={data.saves} />
  ) : (
    <p className="mt-5 text-sm leading-relaxed text-muted-foreground">
      {t('打开一本书，在阅读工具中选择「AI 续写」。')}
    </p>
  );
}
