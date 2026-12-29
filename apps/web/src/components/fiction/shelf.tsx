'use client';

import { useEffect, useState } from 'react';
import Link from 'next/link';
import { useRouter, useSearchParams } from 'next/navigation';
import { ArrowRight, ChevronRight, LoaderCircle } from 'lucide-react';
import { PageHeading } from '@/components/library/library-ui';
import type {
  FictionCatalog,
  FictionLanguage,
  FictionStory,
} from '@/api-client/fiction';
import {
  fiction,
  Issue,
  Loading,
  lastPathKey,
  progressLabel,
  readerPath,
  useFictionLocale,
  usePendingRequest,
} from './common';
import styles from './fiction.module.css';

export function FictionShelf() {
  const { zh, say } = useFictionLocale();
  const router = useRouter();
  const selected = useSearchParams().get('language');
  const requested = useSearchParams().get('story');
  const language: FictionLanguage =
    selected === 'zh' || selected === 'en' ? selected : zh ? 'zh' : 'en';
  const [catalog, setCatalog] = useState<FictionCatalog>();
  const [issue, setIssue] = useState<unknown>();
  const [reload, setReload] = useState(0);
  const [opening, setOpening] = useState('');
  const pending = usePendingRequest();

  useEffect(() => {
    const controller = new AbortController();
    setIssue(null);
    setCatalog(undefined);
    fiction
      .catalog(language, controller.signal)
      .then((result) => {
        if (controller.signal.aborted) return;
        // 回看其他分支也算一次阅读，优先恢复上次打开的分支，不依赖最近写入时间。
        const lastRead = new Set<string>();
        try {
          for (const save of result.saves) {
            if (sessionStorage.getItem(lastPathKey(save)) === save.id) lastRead.add(save.id);
          }
        } catch (error) {
          console.error('fiction.lastRead', error);
        }
        setCatalog({
          ...result,
          saves: [...result.saves].sort(
            (a, b) => Number(lastRead.has(b.id)) - Number(lastRead.has(a.id)),
          ),
        });
      })
      .catch((error) => {
        if (!controller.signal.aborted) setIssue(error);
      });
    return () => controller.abort();
  }, [language, reload]);

  async function start(story: FictionStory) {
    if (pending.current) return;
    const controller = new AbortController();
    pending.current = controller;
    setOpening(story.id);
    setIssue(null);
    try {
      const session = await fiction.start(story.id, language, controller.signal);
      if (!controller.signal.aborted) router.push(readerPath(session.save.id));
    } catch (error) {
      if (controller.signal.aborted) return;
      pending.current = null;
      setIssue(error);
      setOpening('');
    }
  }

  const saves = catalog?.saves.filter((save) => save.language === language) ?? [];
  // Feature an unopened recommendation without starting a new save on a link click.
  const stories = [...(catalog?.stories ?? [])].sort((a,b)=>Number(b.id===requested)-Number(a.id===requested));

  const cover = (story: FictionStory, hero: boolean) => {
    const save = saves.find((entry) => entry.storyId === story.id);
    const picture = story.cover && (
      <img src={story.cover} alt="" width={900} height={600} className={styles.cover} />
    );
    const copy = (
      <div className={styles.copy}>
        <span className={styles.genre}>{story.genre}</span>
        <h2 className="font-serif font-semibold">{story.title}</h2>
        <p>{story.blurb}</p>
        <span className={styles.cta}>
          {opening === story.id ? (
            <LoaderCircle className="animate-spin" size={18} />
          ) : (
            <>
              {save?.ended
                ? say('回顾结局', 'Revisit ending')
                : save
                  ? say('继续阅读', 'Continue reading')
                  : say('开始阅读', 'Start reading')}
              <ArrowRight size={18} />
            </>
          )}
        </span>
      </div>
    );
    const className = hero ? styles.hero : styles.tile;
    return save ? (
      <Link key={story.id} className={className} href={readerPath(save.id)}>
        {picture}
        {copy}
      </Link>
    ) : (
      <button
        key={story.id}
        className={className}
        disabled={!!opening}
        onClick={() => void start(story)}
      >
        {picture}
        {copy}
      </button>
    );
  };

  return (
    <main className={'library-container ' + styles.shelf}>
      <PageHeading title={say('互动小说', 'Interactive fiction')}>
        <select
          className={styles.language}
          value={language}
          disabled={!!opening}
          aria-label={say('作品语言', 'Story language')}
          onChange={(event) =>
            router.replace('/fiction?language=' + event.target.value, { scroll: false })
          }
        >
          <option value="zh">中文</option>
          <option value="en">English</option>
        </select>
      </PageHeading>
      {!!issue && <Issue error={issue} retry={() => setReload((n) => n + 1)} />}
      {!catalog && !issue && <Loading />}
      {catalog &&
        (stories.length ? (
          <>
            {cover(stories[0], true)}
            {!!saves.length && (
              <section className="mt-10">
                <h2 className="mb-2 text-lg font-semibold">{say('我的故事线', 'My storylines')}</h2>
                <div className={styles.savedRows}>
                  {saves.map((save) => {
                    const story = stories.find((item) => item.id === save.storyId);
                    return (
                      <Link key={save.id} href={readerPath(save.id)} className={styles.saved}>
                        {story?.cover && <img src={story.cover} width={75} height={50} alt="" />}
                        <div className="min-w-0 flex-1">
                          <h3 className="truncate text-base font-medium">
                            {story?.title} · {save.name}
                          </h3>
                          <p className="mt-1 truncate text-sm">{save.preview}</p>
                        </div>
                        <span className="text-xs">{progressLabel(save, zh)}</span>
                        <ChevronRight size={17} />
                      </Link>
                    );
                  })}
                </div>
              </section>
            )}
            {stories.length > 1 && (
              <section className="mt-10">
                <h2 className="mb-5 text-lg font-semibold">{say('更多故事', 'More stories')}</h2>
                <div className={styles.tiles}>
                  {stories.slice(1).map((story) => cover(story, false))}
                </div>
              </section>
            )}
          </>
        ) : (
          <p>{say('这里暂时没有可读的故事。', 'No stories are available yet.')}</p>
        ))}
    </main>
  );
}
