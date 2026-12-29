'use client';

import { apiFetch } from '@/lib/api-fetch';
import { useCallback, useEffect, useRef, useState } from 'react';
import { Check, Copy, FileAudio, FileVideo, RefreshCw, Trash2, Upload } from 'lucide-react';
import { useAdminLanguage } from './admin-language';

type Asset = { url: string; byteLength: number; uploadedAt?: string };
type Listing = { items: Asset[]; next?: string };
const types = new Map(
  Object.entries({
    jpg: 'image/jpeg',
    jpeg: 'image/jpeg',
    png: 'image/png',
    webp: 'image/webp',
    gif: 'image/gif',
    mp4: 'video/mp4',
    webm: 'video/webm',
    mp3: 'audio/mpeg',
    m4a: 'audio/mp4',
    ogg: 'audio/ogg',
    wav: 'audio/wav',
  }),
);
const accept = [...types.keys()].map((ext) => '.' + ext).join(',');

function size(bytes: number) {
  if (bytes < 1024) return bytes + ' B';
  return bytes < 1048576
    ? (bytes / 1024).toFixed(1) + ' KiB'
    : (bytes / 1048576).toFixed(1) + ' MiB';
}

async function request<T>(options: RequestInit, cursor?: string): Promise<T> {
  const response = await apiFetch(
    '/api/admin/assets' + (cursor ? '?cursor=' + encodeURIComponent(cursor) : ''),
    {
      cache: 'no-store',
      ...options,
    },
  );
  const data = await response.json();
  if (!response.ok)
    throw new Error(
      [data.error || response.statusText, response.headers.get('X-Request-Id')]
        .filter(Boolean)
        .join(' · '),
    );
  return data;
}

function Thumbnail({ url }: { url: string }) {
  if (/\.(mp4|webm)$/i.test(url)) return <FileVideo size={22} />;
  if (/\.(mp3|m4a|ogg|wav)$/i.test(url)) return <FileAudio size={22} />;
  return <img src={url} alt="" className="size-full object-contain" loading="lazy" />;
}

export function PublicAssets() {
  const t = useAdminLanguage();
  const picker = useRef<HTMLInputElement>(null);
  const [file, setFile] = useState<File>();
  const [items, setItems] = useState<Asset[]>([]);
  const [next, setNext] = useState<string>();
  const [pending, setPending] = useState('list');
  const [error, setError] = useState<string>();
  const [notice, setNotice] = useState('');
  const [copied, setCopied] = useState('');
  const mime = file && types.get(file.name.slice(file.name.lastIndexOf('.') + 1).toLowerCase());
  const issue =
    file &&
    (!mime
      ? t('文件格式不支持。', 'Unsupported file type.')
      : !file.size || file.size > 30 * 1024 * 1024
        ? t('请选择不超过 30 MiB 的非空文件。', 'Select a non-empty file up to 30 MiB.')
        : '');

  const perform = useCallback(
    async (action: string, task: () => Promise<void>, signal?: AbortSignal) => {
      setPending(action);
      setError(undefined);
      setNotice('');
      setCopied('');
      try {
        await task();
      } catch (cause) {
        if (signal?.aborted) return;
        console.error('admin.assets.' + action, cause);
        setError(cause instanceof Error ? cause.message : '');
      } finally {
        if (!signal?.aborted) setPending('');
      }
    },
    [],
  );

  const load = useCallback(
    (cursor?: string, signal?: AbortSignal) =>
      perform(
        'list',
        async () => {
          const page = await request<Listing>({ signal }, cursor);
          if (signal?.aborted) return;
          setItems((current) => {
            if (!cursor) return page.items;
            const seen = new Set(current.map((item) => item.url));
            return [...current, ...page.items.filter((item) => !seen.has(item.url))];
          });
          setNext(page.next);
        },
        signal,
      ),
    [perform],
  );

  useEffect(() => {
    const controller = new AbortController();
    void load(undefined, controller.signal);
    return () => controller.abort();
  }, [load]);

  function upload() {
    if (!file || !mime || issue || pending) return;
    void perform('upload', async () => {
      const asset = await request<Asset>({
        method: 'POST',
        headers: { 'Content-Type': mime },
        body: file,
      });
      setItems((current) => [asset, ...current.filter((item) => item.url !== asset.url)]);
      setFile(undefined);
      if (picker.current) picker.current.value = '';
      setNotice(t('已公开，链接见列表首行。', 'Published. The link is at the top of the list.'));
    });
  }

  function remove(url: string) {
    const message = t(
      '确认删除这份素材？所有引用该链接的页面都将无法加载它。缓存副本可能仍会短暂可见。',
      'Delete this asset? Links to it will break. Cached copies may remain visible briefly.',
    );
    if (!window.confirm(message + '\n\n' + url)) return;
    void perform('delete', async () => {
      await request({
        method: 'DELETE',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ url }),
      });
      setItems((current) => current.filter((item) => item.url !== url));
      setNotice(
        t(
          '已删除。缓存副本可能仍会短暂可见。',
          'Deleted. Cached copies may remain visible briefly.',
        ),
      );
    });
  }

  return (
    <>
      <header className="admin-heading">
        <h1>{t('公共素材', 'Public assets')}</h1>
        <button className="admin-button" disabled={!!pending} onClick={() => void load()}>
          <RefreshCw size={15} className={pending === 'list' ? 'animate-spin' : undefined} />
          {t('刷新', 'Refresh')}
        </button>
      </header>
      <section className="admin-inset grid gap-3">
        <p>
          {t(
            '上传后立即公开，任何拿到链接的人都能访问。请勿上传私人书籍或未发布的内容。',
            'Uploads are public immediately. Anyone with the link can access them. Keep private books and drafts out of this library.',
          )}
        </p>
        <div className="admin-actions">
          <input
            hidden
            ref={picker}
            type="file"
            accept={accept}
            onChange={(event) => setFile(event.target.files?.[0])}
          />
          <button
            className="admin-button"
            disabled={!!pending}
            onClick={() => picker.current?.click()}
          >
            {t('选择文件', 'Choose file')}
          </button>
          {file && (
            <span>
              {file.name} · {size(file.size)}
            </span>
          )}
          <button
            className="admin-button admin-primary"
            onClick={upload}
            disabled={!!pending || !file || !!issue}
          >
            <Upload size={15} />
            {pending === 'upload'
              ? t('正在上传…', 'Uploading…')
              : t('上传并公开', 'Upload and publish')}
          </button>
        </div>
        <p className="admin-note">
          JPG, PNG, WebP, GIF · MP4, WebM · MP3, M4A, OGG, WAV ·{' '}
          {t('每个文件不超过 30 MiB', 'Up to 30 MiB per file')}
        </p>
        {issue && (
          <p role="alert" className="admin-danger">
            {issue}
          </p>
        )}
      </section>
      {error !== undefined && (
        <p className="admin-message mt-3" role="alert">
          {t('操作失败，请重试。', 'Request failed. Try again.')} {error}
        </p>
      )}
      {notice && (
        <p className="admin-message mt-3" role="status">
          {notice}
        </p>
      )}
      <h2 className="mt-6">{t('已上传的素材', 'Uploaded assets')}</h2>
      <ul aria-busy={pending === 'list'}>
        {items.map(({ url, byteLength, uploadedAt }) => (
          <li key={url} className="admin-toolbar border-b border-[var(--rule)]">
            <div className="flex min-w-0 flex-1 basis-72 items-center gap-3">
              <span className="grid size-14 shrink-0 place-items-center overflow-hidden rounded-md bg-[var(--wash)] text-[var(--subtle)]">
                <Thumbnail url={url} />
              </span>
              <div className="grid min-w-0 gap-1">
                <a
                  className="admin-link break-all font-mono text-xs"
                  href={url}
                  target="_blank"
                  rel="noreferrer"
                >
                  {url}
                </a>
                <span className="admin-subtle">
                  {size(byteLength)}
                  {uploadedAt && (
                    <time dateTime={uploadedAt}>
                      {' '}
                      · {new Date(uploadedAt).toLocaleString(t('zh-CN', 'en-US'))}
                    </time>
                  )}
                </span>
              </div>
            </div>
            <div className="admin-actions">
              <button
                className="admin-button"
                disabled={!!pending}
                onClick={() =>
                  void perform('copy', async () => {
                    await navigator.clipboard.writeText(url);
                    setCopied(url);
                  })
                }
              >
                {copied === url ? (
                  <>
                    <Check size={15} />
                    {t('已复制', 'Copied')}
                  </>
                ) : (
                  <>
                    <Copy size={15} />
                    {t('复制链接', 'Copy link')}
                  </>
                )}
              </button>
              <button
                className="admin-button admin-ghost admin-danger"
                disabled={!!pending}
                onClick={() => remove(url)}
              >
                <Trash2 size={15} />
                {t('删除', 'Delete')}
              </button>
            </div>
          </li>
        ))}
      </ul>
      {pending === 'list' ? (
        <p role="status" className="admin-empty">
          {t('加载中…', 'Loading…')}
        </p>
      ) : next ? (
        <button className="admin-button mt-4" disabled={!!pending} onClick={() => void load(next)}>
          {t('加载更多', 'Load more')}
        </button>
      ) : (
        !items.length &&
        error === undefined && (
          <p className="admin-empty">{t('暂无公共素材', 'No public assets yet')}</p>
        )
      )}
    </>
  );
}
