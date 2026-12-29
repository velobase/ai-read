import { apiFetch } from '@/lib/api-fetch';
import type { OutreachRequest, OutreachSnapshot } from '@/api-client/outreach';

const deviceKey = 'bypage.outreach.installation';
const ownerKey = 'bypage.outreach.owner';
const workerCache = 'bypage-notifications';
const binding = '/bypage-push/registration';

export type Permission = NotificationPermission | 'unsupported';
export type Command = Omit<
  OutreachRequest,
  'installationId' | 'platform' | 'timezone' | 'locale' | 'op'
> & { op: Exclude<OutreachRequest['op'], 'unregister'> };

export function permission(): Permission {
  return window.isSecureContext &&
    'Notification' in window &&
    'serviceWorker' in navigator &&
    'PushManager' in window &&
    'caches' in window
    ? Notification.permission
    : 'unsupported';
}

function installationId() {
  const stored = localStorage.getItem(deviceKey);
  if (stored) return stored;
  const id = crypto.randomUUID();
  localStorage.setItem(deviceKey, id);
  return id;
}

export async function request(
  input: Command,
  userId: string,
  locale: string,
): Promise<OutreachSnapshot> {
  const body: OutreachRequest = {
    ...input,
    installationId: installationId(),
    platform: 'web',
    locale,
    timezone: Intl.DateTimeFormat().resolvedOptions().timeZone,
  };
  const res = await apiFetch('/api/outreach', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'X-Reader-User': userId },
    body: JSON.stringify(body),
    cache: 'no-store',
  });
  if (res.status === 401) window.dispatchEvent(new Event('ai-read-identity-refresh'));
  if (!res.ok) throw new Error(`outreach.${input.op} ${res.status} ${await res.text()}`);
  const data: OutreachSnapshot = await res.json();
  if (data.userId !== userId) {
    window.dispatchEvent(new Event('ai-read-identity-refresh'));
    throw new Error('outreach.account_changed');
  }
  return data;
}

async function unregister(id: string) {
  const response = await apiFetch('/api/outreach', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ op: 'unregister', installationId: id, platform: 'web' }),
    keepalive: true,
    signal: AbortSignal.timeout(8000),
  });
  if (!response.ok)
    throw new Error(`outreach.unregister ${response.status} ${await response.text()}`);
}

async function unsubscribe() {
  if (!('serviceWorker' in navigator)) return;
  const registration = await navigator.serviceWorker.getRegistration('/');
  if (!registration || !registration.active?.scriptURL.endsWith('/bypage-push.js')) return;
  const subscription = await registration.pushManager?.getSubscription();
  if (subscription) await subscription.unsubscribe();
  for (const notification of await registration.getNotifications()) {
    if (notification.tag.startsWith('bypage:')) notification.close();
  }
}

// Logout must still work offline. Drop the worker binding first and invalidate
// the browser endpoint independently of server-side cleanup.
export async function disconnectPush() {
  try {
    const id = localStorage.getItem(deviceKey);
    localStorage.removeItem(deviceKey);
    localStorage.removeItem(ownerKey);
    const results = await Promise.allSettled([
      'caches' in window && caches.delete(workerCache),
      unsubscribe(),
      id && unregister(id),
    ]);
    for (const r of results)
      if (r.status === 'rejected') console.error('outreach.disconnect', r.reason);
  } catch (error) {
    console.error('outreach.disconnect', error);
  }
}

export async function reconcileAccount(userId?: string) {
  const prior = localStorage.getItem(ownerKey);
  if (prior && prior !== userId) await disconnectPush();
}

function applicationKey(key: string) {
  const b64 = key.replaceAll('-', '+').replaceAll('_', '/');
  return Uint8Array.from(atob(b64.padEnd(Math.ceil(b64.length / 4) * 4, '=')), (c) =>
    c.charCodeAt(0),
  );
}

export async function subscribe(data: OutreachSnapshot, locale: string) {
  if (!data.publicKey || permission() !== 'granted') throw new Error('outreach.push_unavailable');
  const id = installationId();
  const key = applicationKey(data.publicKey);
  await navigator.serviceWorker.register('/bypage-push.js', { scope: '/', updateViaCache: 'none' });
  const worker = await navigator.serviceWorker.ready;
  let sub = await worker.pushManager.getSubscription();
  const current = sub?.options.applicationServerKey;
  if (
    sub &&
    current &&
    (current.byteLength !== key.length ||
      !new Uint8Array(current).every((value, i) => value === key[i]))
  ) {
    await sub.unsubscribe();
    sub = null;
  }
  sub ??= await worker.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: key });
  if (id !== localStorage.getItem(deviceKey)) throw new Error('outreach.account_changed');
  const cache = await caches.open(workerCache);
  const snapshot = await request(
    { op: 'register', subscription: sub.toJSON() },
    data.userId,
    locale,
  );
  if (id !== localStorage.getItem(deviceKey)) {
    await unregister(id);
    throw new Error('outreach.account_changed');
  }
  await cache.put(binding, Response.json({ installationId: id, userId: data.userId }));
  localStorage.setItem(ownerKey, data.userId);
  return snapshot;
}

export function optedIn(userId: string) {
  return localStorage.getItem(ownerKey) === userId;
}
