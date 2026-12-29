import { requestHeaders } from '@/api-client/request-metadata';
import { version } from '../../../../package.json';

// A full document navigation starts a new session. No account or installation ID is used.
let sessionId: string | undefined;
function metadataFor(path: string) {
  if (typeof window === 'undefined') return;
  const url = new URL(path, document.baseURI);
  if (url.origin !== window.location.origin || !url.pathname.startsWith('/api/')) return;

  sessionId ??= crypto.randomUUID?.();
  return requestHeaders({
    platform: 'web',
    version,
    build: process.env.NEXT_PUBLIC_BUILD_ID || undefined,
    environment: process.env.NODE_ENV,
    locale: document.documentElement.lang || navigator.language,
    sessionId,
    requestId: crypto.randomUUID?.(),
  });
}

export function apiFetch(path: string, init?: RequestInit) {
  const metadata = metadataFor(path);
  if (!metadata) return fetch(path, init);

  const headers = new Headers(init?.headers);
  for (const [name, value] of Object.entries(metadata)) {
    if (!headers.has(name)) headers.set(name, value);
  }
  return fetch(path, { ...init, headers, mode: 'same-origin' });
}

// The catalog editor needs upload progress events, which fetch does not expose.
export function openApiUpload(path: string) {
  const xhr = new XMLHttpRequest();
  xhr.open('POST', path);
  for (const [name, value] of Object.entries(metadataFor(path) ?? {})) {
    xhr.setRequestHeader(name, value);
  }
  return xhr;
}
