'use client';

import { useState, type FormEvent } from 'react';
import { Plus, Save } from 'lucide-react';
import { apiFetch } from '@/lib/api-fetch';
import type { StoryItem } from '@/lib/server/admin-stories';
import { useAdminLanguage } from './admin-language';

const fields = [
  ['title', '标题', 'Title', 1],
  ['genre', '类型', 'Genre', 1],
  ['blurb', '首页简介', 'Home description', 2],
  ['premise', '故事设定', 'Premise', 4],
  ['characters', '角色', 'Characters', 4],
  ['direction', '剧情走向', 'Story direction', 4],
  ['opening', '开局正文', 'Opening scene', 7],
] as const;
const languages = ['zh', 'en'] as const;

export function StoriesAdmin({ initial }: { initial: StoryItem[] }) {
  const t = useAdminLanguage();
  const [stories, setStories] = useState(initial);
  const [selected, select] = useState(initial[0]?.id);
  const [busy, setBusy] = useState(false);
  const [dirty, setDirty] = useState(false);
  const [error, setError] = useState('');
  const [saved, setSaved] = useState(false);
  const story = stories.find((item) => item.id === selected);
  const nextSort = Math.max(0, ...stories.map((item) => item.sort)) + 1;
  const invalid = t(
    '请完整填写两种语言的内容，每种语言需要三个不同的选项。',
    'Complete both languages with three different choices in each.',
  );
  const coverIssue = t(
    '请选择 4 MiB 以内的横向 JPEG 图片。',
    'Choose a landscape JPEG up to 4 MiB.',
  );
  const failed = t('保存失败，请重试。', 'Could not save. Try again.');

  function choose(id = '') {
    if (busy || id === selected) return;
    if (dirty && !window.confirm(t('放弃未保存的修改？', 'Discard unsaved changes?'))) return;
    select(id);
    setDirty(false);
    setError('');
    setSaved(false);
  }

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (busy) return;
    const element = event.currentTarget;
    const form = new FormData(element);
    setError('');
    setSaved(false);
    if (
      [...form.values()].some((v) => typeof v === 'string' && !v.trim()) ||
      languages.some(
        (lang) => new Set(form.getAll(lang + '.choices').map((v) => String(v).trim())).size !== 3,
      )
    ) {
      setError(invalid);
      return;
    }
    const file = form.get('cover');
    setBusy(true);
    try {
      if (file instanceof File && file.name) {
        if (file.type !== 'image/jpeg' || !file.size || file.size > 4 * 1024 * 1024) {
          setError(coverIssue);
          return;
        }
        const image = await createImageBitmap(file);
        const landscape = image.width > image.height;
        image.close();
        if (!landscape) {
          setError(coverIssue);
          return;
        }
      }
      const response = await apiFetch('/api/admin/stories', { method: 'POST', body: form });
      const data = await response.json();
      if (!response.ok) {
        const message =
          data.error === 'cover'
            ? coverIssue
            : data.error === 'invalid'
              ? invalid
              : data.error === 'conflict'
                ? t(
                    '内容已变更，请先复制修改内容再刷新页面。',
                    'This story changed. Copy your edits and refresh.',
                  )
                : response.status === 403
                  ? t('需要管理员权限。', 'Administrator access required.')
                  : failed;
        setError([message, response.headers.get('X-Request-Id')].filter(Boolean).join(' · '));
        return;
      }
      setStories(data.stories);
      select(data.id);
      setDirty(false);
      setSaved(true);
      element.reset();
    } catch (cause) {
      console.error('admin.stories.save', cause);
      setError(
        cause instanceof DOMException && cause.name === 'InvalidStateError' ? coverIssue : failed,
      );
    } finally {
      setBusy(false);
    }
  }

  return (
    <>
      <header className="admin-heading">
        <h1>{t('AI 续写故事', 'AI Story Continuations')}</h1>
        <button className="admin-button" disabled={busy || !story} onClick={() => choose()}>
          <Plus size={15} />
          {t('新增故事', 'New story')}
        </button>
      </header>
      <div className="grid items-start gap-6 lg:grid-cols-[260px_minmax(0,1fr)]">
        <nav
          className="grid max-h-64 gap-1 overflow-auto lg:max-h-none"
          aria-label={t('故事列表', 'Stories')}
        >
          {stories.map((item) => (
            <button
              key={item.id}
              className="admin-nav-link"
              disabled={busy}
              aria-current={item.id === selected ? 'page' : undefined}
              onClick={() => choose(item.id)}
            >
              {item.cover && (
                <img src={item.cover} alt="" className="h-10 w-15 shrink-0 rounded object-cover" />
              )}
              <span className="grid min-w-0 gap-1 text-start">
                <strong>{t(item.zh?.title || '', item.en?.title || '') || item.id}</strong>
                <span className="admin-subtle">
                  #{item.sort} · {item.published ? t('已上架', 'Live') : t('未上架', 'Unlisted')}
                </span>
              </span>
            </button>
          ))}
        </nav>
        <form
          key={story?.version ?? 'new'}
          onSubmit={submit}
          onChange={() => {
            setDirty(true);
            setSaved(false);
            setError('');
          }}
        >
          {story && (
            <>
              <input type="hidden" name="id" value={story.id} />
              <input type="hidden" name="version" value={story.version} />
            </>
          )}
          <fieldset disabled={busy} className="grid min-w-0 gap-5">
            <div className="admin-toolbar sticky top-[58px] z-10 bg-[var(--canvas)]">
              <h2>{story ? t('编辑故事', 'Edit story') : t('新增故事', 'New story')}</h2>
              <button className="admin-button admin-primary" type="submit">
                <Save size={15} />
                {busy ? t('保存中…', 'Saving…') : t('保存', 'Save')}
              </button>
            </div>
            {error && (
              <p className="admin-message" role="alert">
                {error}
              </p>
            )}
            {saved && (
              <p className="admin-message" role="status">
                {t('已保存。', 'Saved.')}
              </p>
            )}
            <div className="admin-actions">
              {story?.cover && (
                <img src={story.cover} alt="" className="h-20 w-30 rounded-md object-cover" />
              )}
              <label className="admin-field flex-1">
                {t(
                  '横向 JPEG 封面，建议 3:2，最大 4 MiB',
                  'Landscape JPEG cover, ideally 3:2, up to 4 MiB',
                )}
                <input
                  className="admin-upload"
                  type="file"
                  name="cover"
                  accept="image/jpeg"
                  required={!story?.cover}
                />
              </label>
              <label className="admin-field">
                {t('排序', 'Position')}
                <input
                  className="admin-input"
                  name="sort"
                  type="number"
                  min={0}
                  max={2147483647}
                  defaultValue={story?.sort ?? nextSort}
                  required
                />
              </label>
              <label className="admin-field">
                {t('上架状态', 'Visibility')}
                <select
                  className="admin-input"
                  name="published"
                  defaultValue={story?.published ? 'yes' : 'no'}
                >
                  <option value="no">{t('未上架', 'Unlisted')}</option>
                  <option value="yes">{t('上架', 'Live')}</option>
                </select>
              </label>
            </div>
            <p className="admin-note">
              {t(
                '排序数字越小，位置越靠前。已上架的故事按顺序展示，前三本进入首页精选。修改内容会创建新版本，已有存档保留原设定。',
                'Lower positions appear first. The first three live stories are featured. Content edits create a new version. Existing saves keep their original setting.',
              )}
            </p>
            <div className="grid gap-6 xl:grid-cols-2">
              {languages.map((lang) => (
                <section key={lang} className="grid min-w-0 content-start gap-3">
                  <h2>{lang === 'zh' ? '简体中文' : 'English'}</h2>
                  {fields.map(([key, zh, en, rows]) => (
                    <label className="admin-field" key={key}>
                      {t(zh, en)}
                      {rows === 1 ? (
                        <input
                          className="admin-input"
                          name={lang + '.' + key}
                          lang={lang}
                          defaultValue={story?.[lang]?.[key]}
                          required
                        />
                      ) : (
                        <textarea
                          className="admin-input"
                          name={lang + '.' + key}
                          lang={lang}
                          rows={rows}
                          defaultValue={story?.[lang]?.[key]}
                          required
                        />
                      )}
                    </label>
                  ))}
                  {[0, 1, 2].map((index) => (
                    <label className="admin-field" key={index}>
                      {t('开局选项', 'First choice')} {index + 1}
                      <input
                        className="admin-input"
                        name={lang + '.choices'}
                        lang={lang}
                        defaultValue={story?.[lang]?.choices[index]}
                        required
                      />
                    </label>
                  ))}
                </section>
              ))}
            </div>
          </fieldset>
        </form>
      </div>
    </>
  );
}
