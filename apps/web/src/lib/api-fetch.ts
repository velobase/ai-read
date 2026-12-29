import { clientFields, requestHeaders } from '@/api-client/request-metadata';
import { version } from '../../../../package.json';

// This ID belongs to this browser's site storage, independent of the account and push token.
const installationKey = 'leafread.installation.id';
const uuidV4 = clientFields.installationId[2];
let memoryInstallationId: string | undefined;

function installationId() {
  if (memoryInstallationId) return memoryInstallationId;
  let created: string | undefined;
  try {
    // Read on every request so tabs converge even if they first opened simultaneously.
    const stored = localStorage.getItem(installationKey);
    if (stored && uuidV4.test(stored)) return stored;
    created = crypto.randomUUID?.();
    if (!created) return;
    localStorage.setItem(installationKey, created);
    const current = localStorage.getItem(installationKey);
    if (current && uuidV4.test(current)) return current;
  } catch (error) {
    console.warn('web.installation.storage', error);
  }
  // Some browsers silently drop writes when site storage is unavailable.
  memoryInstallationId = created ?? crypto.randomUUID?.();
  return memoryInstallationId;
}

// Full navigation creates a new module instance. Also rotate on account and bfcache changes.
let sessionId: string | undefined;
export function resetApiSession() {
  sessionId = undefined;
}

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
    installationId: installationId(),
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
