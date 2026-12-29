import { apiFetch, openApiUpload } from '@/lib/api-fetch';
import type { Translate } from './admin-language';

export type Metadata = {
  slug: string;
  title: string;
  author: string;
  description: string;
  language: string;
  category: string;
  sourceUrl: string;
};

export type Edition = {
  id: string;
  state: string;
  chapterCount: number;
  paragraphCount: number;
  characterCount: number;
  warnings: string[];
  createdAt: string;
  job: { state: string; error: string | null } | null;
};

export type Entry = Metadata & {
  id: string;
  editions: Edition[];
  publication: { editionId: string } | null;
};

export type Collection = {
  id: string;
  title: string;
  description: string;
  sortOrder: number;
  items: { bookId: string; sortOrder: number }[];
};

export type Catalog = { books: Entry[]; collections: Collection[] };

export function editionState(edition: Edition, t: Translate) {
  const state = edition.job?.state || edition.state;
  const labels: Record<string, string> = {
    queued: t('等待解析', 'Queued'),
    running: t('解析中', 'Parsing'),
    ready: t('解析完成', 'Ready'),
    failed: t('解析失败', 'Failed'),
  };
  return {
    label: labels[state] ?? state,
    tone: state === 'ready' ? 'success' : state === 'failed' ? 'error' : 'warning',
  };
}

export function catalogError(cause: unknown, t: Translate) {
  const fallback = t('操作失败，请重试。', 'Request failed. Please try again.');
  if (!(cause instanceof Error)) return fallback;
  const translations: Record<string, string> = {
    'Administrator access required': '需要管理员权限。',
    'This URL or edition already exists': '该网址或版本已存在。',
    'Book or edition not found': '找不到这本书或该版本。',
    'Invalid collection': '请检查书单信息，最多可以选择 100 本书。',
    'Use lowercase letters, numbers and hyphens for the URL': '网址标识请使用小写字母和数字，词间用连字符连接。',
    'Source must be an HTTPS URL': '来源链接必须以 https:// 开头。',
    'Invalid language': '请输入有效的语言代码。',
    'Invalid file name': '文件名无效。',
    'Please upload EPUB, PDF or UTF-8 TXT': '请上传 EPUB、PDF 或 UTF-8 编码的 TXT 文件。',
    'Unable to save. Please retry.': '保存失败，请重试。',
    'Only failed imports can be retried': '只能重试导入失败的版本。',
    'Finish parsing and preview a ready edition before publishing': '请先完成解析并预览该版本，再上架。',
  };
  const message = cause.message;
  return message ? t(translations[message] ?? message, message) : fallback;
}

export async function catalogRequest<T>(path: string, options?: RequestInit): Promise<T> {
  const response = await apiFetch('/api/admin/' + path, options);
  const body = await response.json();
  if (!response.ok) throw new Error(body.error);
  return body;
}

export function saveCatalog<T>(path: string, body: unknown, method: 'POST' | 'PATCH' = 'POST') {
  return catalogRequest<T>(path, {
    method,
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });
}

export function uploadEdition(id: string, file: File, progress: (value: number) => void, t: Translate) {
  return new Promise<void>((resolve, reject) => {
    if (file.size > 30 * 1024 * 1024 || !file.size) {
      reject(new Error(t('请上传不超过 30 MB 的非空文件。', 'Choose a non-empty file up to 30 MB.')));
      return;
    }
    const xhr = openApiUpload(`/api/admin/catalog/${id}/upload`);
    xhr.setRequestHeader('Content-Type', 'application/octet-stream');
    xhr.setRequestHeader('X-File-Name', encodeURIComponent(file.name));
    xhr.upload.onprogress = (event) => {
      if (event.lengthComputable) progress(Math.round((event.loaded / event.total) * 100));
    };
    xhr.onload = () => {
      if (xhr.status >= 200 && xhr.status < 300) resolve();
      else {
        try {
          reject(new Error(JSON.parse(xhr.responseText).error));
        } catch (error) {
          console.error('catalog.admin.upload', error);
          reject(new Error(t('上传失败，请重试。', 'Upload failed. Try again.')));
        }
      }
    };
    xhr.onerror = () => reject(new Error(t('上传中断，请重试。', 'Upload interrupted. Please retry.')));
    xhr.timeout = 180000;
    xhr.ontimeout = () => reject(new Error(t('上传超时。', 'Upload timed out.')));
    xhr.send(file);
  });
}
