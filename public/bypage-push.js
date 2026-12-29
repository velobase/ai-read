// Same-origin Web Push only. Never cache pages, session cookies or notification bodies.
const binding = '/bypage-push/registration';
const workerCache = 'bypage-notifications';
const windows = () => self.clients.matchAll({ type: 'window', includeUncontrolled: true });
self.addEventListener('install', (event) => event.waitUntil(self.skipWaiting()));
self.addEventListener('activate', (event) => event.waitUntil(self.clients.claim()));

async function boundUser() {
  const cache = await caches.open(workerCache);
  const response = await cache.match(binding);
  return response && response.json();
}

async function refreshWindows(renew = false) {
  const pages = await windows();
  for (const page of pages) page.postMessage({ type: 'bypage:notifications', renew });
}

async function receive({ title, body, data }) {
  if (data?.schema !== 1 || !data.deliveryId || !data.userId) return;
  const owner = await boundUser();
  if (owner?.userId !== data.userId) return;
  const response = await fetch('/api/outreach', {
    method: 'POST',
    credentials: 'same-origin',
    cache: 'no-store',
    headers: { 'Content-Type': 'application/json', 'X-Reader-User': owner.userId },
    body: JSON.stringify({
      op: 'received',
      platform: 'web',
      installationId: owner.installationId,
      id: data.deliveryId,
    }),
  });
  // Don't display content when this account was signed out on another device.
  if ([401, 403, 404].includes(response.status)) return;
  if (!response.ok)
    throw new Error(`outreach.received ${response.status} ${await response.text()}`);
  const snapshot = await response.json();
  if (
    snapshot.userId !== owner.userId ||
    !snapshot.registered ||
    !snapshot.enabled ||
    !snapshot.preferences.push ||
    !snapshot.preferences[data.category]
  )
    return;
  if ((await boundUser())?.installationId !== owner.installationId) return;

  // The OS is the sole presenter, including foreground tabs. Use a stable tag
  // for retries. Tabs reload the inbox counter without adding a second toast.
  const tag = 'bypage:' + data.deliveryId;
  if (!(await self.registration.getNotifications({ tag })).length) {
    const preview = snapshot.preferences.preview;
    await self.registration.showNotification(preview ? title : 'LeafRead', {
      body: preview ? body : '',
      tag,
      renotify: false,
      data: { deliveryId: data.deliveryId, userId: owner.userId },
    });
  }
  await refreshWindows();
}

self.addEventListener('push', (event) => {
  if (event.data) event.waitUntil(receive(event.data.json()));
});

self.addEventListener('pushsubscriptionchange', (event) => {
  // The client renews using the current public key on its next visible refresh.
  event.waitUntil(refreshWindows(true));
});

async function openInbox(data) {
  if (!data?.deliveryId || (await boundUser())?.userId !== data.userId) return;
  const link = new URL('/me/notifications', self.location.origin);
  link.searchParams.set('deliveryId', data.deliveryId);
  const inbox = (await windows()).find((page) => new URL(page.url).pathname === link.pathname);
  // Keep reading positions and unsaved work intact in any other open tab.
  if (inbox) {
    const page = await inbox.navigate(link.href);
    if (page) return page.focus();
  }
  return self.clients.openWindow(link.href);
}

self.addEventListener('notificationclick', (event) => {
  event.notification.close();
  event.waitUntil(openInbox(event.notification.data));
});
