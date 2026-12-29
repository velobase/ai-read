'use client';

import { useMemo, useState } from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { LoaderCircle, Sparkles } from 'lucide-react';
import {
  continuationSource,
  naturalPrompt,
  type FictionLanguage,
  type FictionMove,
} from '@/api-client/fiction';
import { useIdentity } from '@/components/auth/identity-provider';
import { Button } from '@/components/ui/button';
import { Textarea } from '@/components/ui/textarea';
import { useI18n } from '@/lib/i18n/provider';
import type { Book } from '@/lib/types';
import {
  fiction,
  HistoryRows,
  Issue,
  Loading,
  originalPath,
  continuationPath,
  retryMove,
  useSaveList,
  usePendingRequest,
} from './common';

export function StartContinuation({
  book,
  chapterIndex,
  paragraphId,
  preferredLanguage,
}: {
  book: Book;
  chapterIndex: number;
  paragraphId: string;
  preferredLanguage: string;
}) {
  const router = useRouter();
  const { t, locale } = useI18n();
  const { user, enabled } = useIdentity();
  const { data, issue, retry } = useSaveList({ bookId: book.id });
  const source = useMemo(
    () => continuationSource(book, chapterIndex, paragraphId),
    [book, chapterIndex, paragraphId],
  );
  const [language, setLanguage] = useState<FictionLanguage>(() =>
    /^(zh|en)\b/.test(preferredLanguage)
      ? preferredLanguage.startsWith('zh')
        ? 'zh'
        : 'en'
      : locale.startsWith('zh')
        ? 'zh'
        : 'en',
  );
  const [draft, setDraft] = useState('');
  const [stream, setStream] = useState<string>();
  const [failure, setFailure] = useState<unknown>();
  const [failedMove, setFailedMove] = useState<FictionMove>();
  const pending = usePendingRequest();
  const returnTo = source ? originalPath(source) : '/library';

  async function write() {
    if (!source || !data?.canGenerate || pending.current) return;
    const { signal } = (pending.current = new AbortController());
    setStream('');
    setFailure(undefined);
    let move = failedMove;
    try {
      // Only an explicit confirmation can send source text or initiate generation.
      if (!move) {
        const { save, pending: inProgress } = await fiction.start(source, language, signal);
        if (signal.aborted) return;
        if (inProgress || save.number > 0 || save.ended) {
          router.push(continuationPath(save.id));
          return;
        }
        move = {
          sessionId: save.id,
          headId: save.headId,
          actionId: crypto.randomUUID(),
          text: draft.trim() || naturalPrompt(language),
        };
      }
      const result = await fiction.advance(
        move,
        (text) => {
          if (!signal.aborted) setStream(text);
        },
        signal,
      );
      if (!signal.aborted) router.push(continuationPath(result.save.id));
    } catch (error) {
      if (signal.aborted) return;
      if (move) setFailedMove(retryMove(move, error));
      setFailure(error);
      pending.current = null;
      setStream(undefined);
    }
  }

  if (stream !== undefined)
    return (
      <div className="min-h-0 flex-1 overflow-y-auto px-7 pb-7">
        <p role="status" className="mb-5 flex items-center gap-2 text-sm text-muted-foreground">
          <LoaderCircle className="animate-spin" size={16} /> {t('正在续写…')}
        </p>
        <p
          lang={language}
          dir="ltr"
          className="font-serif text-lg leading-loose whitespace-pre-wrap"
        >
          {stream}
        </p>
      </div>
    );

  return (
    <div className="min-h-0 flex-1 overflow-y-auto px-7 pb-7 text-sm">
      {source ? (
        <>
          <p className="mb-2 truncate font-medium" dir="auto">
            {source.chapterTitle}
          </p>
          <details className="group mb-4 rounded-xl bg-muted px-4 py-3">
            <summary className="cursor-pointer text-xs font-medium text-primary">
              {t('查看原文')}
              <span
                className="mt-2 block max-h-32 overflow-y-auto whitespace-pre-wrap font-serif text-sm leading-7 text-foreground group-open:hidden"
                dir="auto"
              >
                {book.chapters[chapterIndex].paragraphs.find((p) => p.id === paragraphId)?.text}
              </span>
            </summary>
            <blockquote
              className="mt-2 max-h-64 overflow-y-auto whitespace-pre-wrap font-serif leading-7"
              dir="auto"
            >
              {source.excerpt}
            </blockquote>
          </details>
          {issue ? (
            <Issue error={issue} retry={retry} returnTo={returnTo} />
          ) : !data ? (
            <Loading />
          ) : data.canGenerate ? (
            <form
              className="grid gap-4"
              onSubmit={(event) => {
                event.preventDefault();
                void write();
              }}
            >
              <label className="flex items-center justify-between">
                {t('续写语言')}
                <select
                  className="min-h-10 rounded-lg border bg-card px-3"
                  disabled={!!failedMove}
                  value={language}
                  onChange={(e) => setLanguage(e.target.value as FictionLanguage)}
                >
                  <option value="zh">中文</option>
                  <option value="en">English</option>
                </select>
              </label>
              <Textarea
                aria-label={t('续写方向（可选）')}
                placeholder={t('续写方向（可选）')}
                rows={3}
                disabled={!!failedMove}
                value={draft}
                onChange={(e) => setDraft(e.target.value)}
                dir="auto"
              />
              <p className="text-xs leading-5 text-muted-foreground">
                {t(
                  '确认后，将从本章开头到本段的原文和你的要求发送给 AI。续写会自动保存在服务器上，原书不变。',
                )}
              </p>
              <p className="text-xs leading-5 text-muted-foreground">
                {t('如启用计费，创建存档和每次续写可能消耗积分。')}
              </p>
              {!!failure && (
                <Issue
                  error={failure}
                  returnTo={failedMove ? continuationPath(failedMove.sessionId) : returnTo}
                />
              )}
              {failedMove && (
                <Link
                  className="text-center text-primary underline"
                  href={continuationPath(failedMove.sessionId)}
                >
                  {t('打开存档')}
                </Link>
              )}
              <Button type="submit" className="h-11 rounded-full">
                <Sparkles size={16} />
                {failure ? t('重试') : draft.trim() ? t('按提示续写') : t('自然续写')}
              </Button>
            </form>
          ) : enabled && !user ? (
            <Button asChild className="w-full rounded-full">
              <Link href={'/login?returnTo=' + encodeURIComponent(returnTo)}>
                {t('登录后使用 AI 续写')}
              </Link>
            </Button>
          ) : (
            <p>{t('AI 服务暂时不可用，仍可继续本地阅读。')}</p>
          )}
        </>
      ) : (
        <p>{t('请先选择有正文的段落。')}</p>
      )}
      {!!data?.saves.length && (
        <section className="mt-7">
          <h3 className="font-semibold">{t('续写存档')}</h3>
          <HistoryRows saves={data.saves} />
        </section>
      )}
    </div>
  );
}
