'use client';

import { useMemo, useState } from 'react';
import Link from 'next/link';
import { useRouter, useSearchParams } from 'next/navigation';
import { ArrowRight, ChevronRight, LoaderCircle } from 'lucide-react';
import type { FictionLanguage, FictionStory } from '@/api-client/fiction';
import { PageHeading } from '@/components/library/library-ui';
import {
  fiction,
  Issue,
  Loading,
  lastPathKey,
  savePath,
  storyShelfPath,
  usePendingRequest,
  useSaveList,
} from '@/components/reader/continuation/common';
import { useI18n } from '@/lib/i18n/provider';
import styles from './shelf.module.css';

export function FictionShelf() {
  const { locale } = useI18n();
  const params = useSearchParams();
  const selected = params.get('language');
  const language =
    selected === 'zh' || selected === 'en' ? selected : locale.startsWith('zh') ? 'zh' : 'en';
  return <Stories key={language} language={language} requested={params.get('story')} />;
}

function Stories({ language, requested }: { language: FictionLanguage; requested: string | null }) {
  const { t } = useI18n();
  const router = useRouter();
  const { data, issue, retry } = useSaveList({ storyLanguage: language });
  const [opening, setOpening] = useState('');
  const [failure, setFailure] = useState<unknown>();
  const pending = usePendingRequest();
  const returnTo = storyShelfPath(language);

  const saves = useMemo(() => {
    const items = data?.saves.filter((save) => !save.source && save.language === language) ?? [];
    // Returning to a branch counts as reading even when it has not been edited.
    const lastRead = new Set<string>();
    try {
      for (const save of items) {
        if (sessionStorage.getItem(lastPathKey(save)) === save.id) lastRead.add(save.id);
      }
    } catch (error) {
      console.error('fiction.lastRead', error);
    }
    return items.sort((a, b) => Number(lastRead.has(b.id)) - Number(lastRead.has(a.id)));
  }, [data, language]);
  const stories = [...(data?.stories ?? [])].sort(
    (a, b) => Number(b.id === requested) - Number(a.id === requested),
  );

  async function start(story: FictionStory) {
    if (pending.current) return;
    const { signal } = (pending.current = new AbortController());
    setOpening(story.id);
    setFailure(undefined);
    try {
      const session = await fiction.startStory(story.id, language, signal);
      if (!signal.aborted) router.push(savePath(session.save));
    } catch (error) {
      if (signal.aborted) return;
      pending.current = null;
      setFailure(error);
      setOpening('');
    }
  }

  const cover = (story: FictionStory, hero: boolean) => {
    const save = saves.find((entry) => entry.storyId === story.id);
    const content = (
      <>
        {story.cover && (
          <img src={story.cover} alt="" width={900} height={600} className={styles.cover} />
        )}
        <div className={styles.copy}>
          <span className={styles.genre}>{story.genre}</span>
          <h2 className="font-serif font-semibold">{story.title}</h2>
          <p>{story.blurb}</p>
          <span className={styles.cta}>
            {opening === story.id ? (
              <LoaderCircle className="animate-spin" size={18} />
            ) : (
              <>
                {save?.ended ? t('回顾结局') : save ? t('继续阅读') : t('开始阅读')}
                <ArrowRight size={18} className="rtl:rotate-180" />
              </>
            )}
          </span>
        </div>
      </>
    );
    const className = hero ? styles.hero : styles.tile;
    return save ? (
      <Link key={story.id} className={className} href={savePath(save)}>
        {content}
      </Link>
    ) : (
      <button
        key={story.id}
        className={className}
        disabled={!!opening}
        onClick={() => void start(story)}
      >
        {content}
      </button>
    );
  };

  return (
    <main className={'library-container ' + styles.shelf}>
      <PageHeading title={t('AI 续写故事')}>
        <select
          className={styles.language}
          value={language}
          disabled={!!opening}
          aria-label={t('作品语言')}
          onChange={(event) =>
            router.replace(storyShelfPath(event.target.value as FictionLanguage), { scroll: false })
          }
        >
          <option value="zh">中文</option>
          <option value="en">English</option>
        </select>
      </PageHeading>
      {!!issue && <Issue error={issue} retry={retry} returnTo={returnTo} />}
      {!!failure && <Issue error={failure} returnTo={returnTo} />}
      {!data && !issue && <Loading />}
      {data && (
        <>
          {stories.length ? (
            <>
              <p className="mb-4 text-xs leading-relaxed text-muted-foreground">
                {t('如启用计费，创建存档和每次续写可能消耗积分。')}
              </p>
              {cover(stories[0], true)}
            </>
          ) : (
            <p>{t('暂时没有可读的故事。')}</p>
          )}
          {!!saves.length && (
            <section className="mt-10">
              <h2 className="mb-2 text-lg font-semibold">{t('续写存档')}</h2>
              <div className={styles.savedRows}>
                {saves.map((save) => {
                  const story = save.story ?? stories.find((item) => item.id === save.storyId);
                  return (
                    <Link key={save.id} href={savePath(save)} className={styles.saved}>
                      {story?.cover && <img src={story.cover} width={75} height={50} alt="" />}
                      <div className="min-w-0 flex-1">
                        <h3 className="truncate text-base font-medium">
                          {save.title} · {save.name}
                        </h3>
                        <p className="mt-1 truncate text-sm">{save.preview}</p>
                      </div>
                      <span className="text-xs">
                        {save.ended
                          ? t('已完结')
                          : save.number
                            ? t('第 {number} 回', { number: save.number })
                            : t('开篇')}
                      </span>
                      <ChevronRight size={17} className="rtl:rotate-180" />
                    </Link>
                  );
                })}
              </div>
            </section>
          )}
          {stories.length > 1 && (
            <section className="mt-10">
              <h2 className="mb-5 text-lg font-semibold">{t('更多故事')}</h2>
              <div className={styles.tiles}>
                {stories.slice(1).map((story) => cover(story, false))}
              </div>
            </section>
          )}
        </>
      )}
    </main>
  );
}
