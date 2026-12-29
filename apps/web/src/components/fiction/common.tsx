'use client';

import { useEffect, useRef } from 'react';
import Link from 'next/link';
import { ArrowRight, LoaderCircle } from 'lucide-react';
import { useI18n } from '@/lib/i18n/provider';
import { storageKey, storageUserId } from '@/lib/storage-scope';
import {
  createFictionClient,
  saveRequests,
  type FictionSave,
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

export const lastPathKey = (save: FictionSave) =>
  storageKey('fiction-last:' + save.language + ':' + save.storyId);

export const readerPath = (id: string) => '/fiction/' + encodeURIComponent(id);

export function useFictionLocale() {
  const { locale } = useI18n();
  const zh = locale.startsWith('zh');
  return { zh, say: (chinese: string, english: string) => (zh ? chinese : english) };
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

export function progressLabel(save: FictionSave, zh: boolean) {
  if (save.ended) return zh ? '已完结' : 'Finished';
  if (!save.number) return zh ? '开篇' : 'Opening';
  return zh ? '第 ' + save.number + ' 回' : 'Turn ' + save.number;
}

export function Loading() {
  const { say } = useFictionLocale();
  return (
    <div className="flex min-h-[44dvh] items-center justify-center gap-3 text-sm" role="status">
      <LoaderCircle className="animate-spin" size={18} />
      {say('正在打开故事…', 'Opening your story…')}
    </div>
  );
}

export function Issue({ error, retry }: { error: unknown; retry?: () => void }) {
  const { say } = useFictionLocale();
  const code = error && typeof error === 'object' && 'code' in error ? error.code : '';
  const login = code === 'login_required';
  return (
    <div
      role="alert"
      className="my-4 flex flex-wrap items-center gap-x-4 gap-y-1 text-sm text-[#9b422b]"
    >
      {code === 'story_changed'
        ? say('这条故事线已有新进展。', 'This story has moved on.')
        : code === 'story_busy'
          ? say('正在完成上一段，请稍后重试。', 'The previous turn is still in progress.')
          : login
            ? say('登录后可以继续故事。', 'Sign in to continue.')
            : error instanceof Error && code
              ? error.message
              : say('连接中断，请再试一次。', 'Connection interrupted. Try again.')}
      {login ? (
        <Link
          className="inline-flex min-h-11 items-center gap-2 underline"
          href="/login?returnTo=%2Ffiction"
        >
          {say('登录', 'Sign in')} <ArrowRight size={15} />
        </Link>
      ) : (
        retry && (
          <button className="min-h-11 underline" onClick={retry}>
            {code === 'story_changed' ? say('刷新进度', 'Refresh') : say('重试', 'Retry')}
          </button>
        )
      )}
    </div>
  );
}
