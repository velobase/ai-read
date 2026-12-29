import * as Notifications from 'expo-notifications';
import * as SecureStore from 'expo-secure-store';
import { randomUUID } from 'expo-crypto';
import { fetch as nativeFetch } from 'expo/fetch';
import { apiOrigin } from './server-origin';
import { deviceHeaders, platform } from './billing-identity';
import type { Locale } from '../i18n';

// This UUID can revoke a registration even after logout. Keep it in the
// device-only Keychain / Android Keystore, never in UI or analytics state.
const key = 'bypage.push.' + encodeURIComponent(apiOrigin).replace(/[^a-zA-Z0-9._-]/g, '_');
const ownerKey = key + '.owner';
const options = { keychainAccessible: SecureStore.AFTER_FIRST_UNLOCK_THIS_DEVICE_ONLY };
let installation: Promise<string> | undefined;

async function loadId() {
  const existing = await SecureStore.getItemAsync(key);
  if (existing) return existing;
  const id = randomUUID();
  await SecureStore.setItemAsync(key, id, options);
  return id;
}

export function installationId() {
  installation ??= loadId().catch((error) => {
    installation = undefined;
    throw error;
  });
  return installation;
}

// Serialize server mutations, including logout, across library remounts.
// An interrupted register may already have reached the server, so persist
// the owner before dispatch and clear it only after a successful revoke.
let queue = Promise.resolve();
function enqueue<T>(task: () => Promise<T>) {
  const result = queue.then(task);
  queue = result.then(
    () => undefined,
    (error) => console.error('push.device', error),
  );
  return result;
}

export function registerInstallation(
  user: string,
  current: () => boolean,
  send: () => Promise<void>,
) {
  return enqueue(async () => {
    if (!current()) return;
    await SecureStore.setItemAsync(ownerKey, user, options);
    if (current()) await send();
  });
}

export function unregisterInstallation(keepUser?: string) {
  return enqueue(async () => {
    const owner = await SecureStore.getItemAsync(ownerKey);
    if (!owner || owner === keepUser) return;
    const id = await installationId();
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 10000);
    try {
      const response = await nativeFetch(apiOrigin + '/api/outreach', {
        method: 'POST',
        credentials: 'omit',
        redirect: 'error',
        signal: controller.signal,
        headers: { ...deviceHeaders(), Origin: apiOrigin, 'Content-Type': 'application/json' },
        body: JSON.stringify({ op: 'unregister', installationId: id, platform }),
      });
      if (!response.ok)
        throw new Error('push.unregister ' + response.status + ' ' + (await response.text()));
      await SecureStore.deleteItemAsync(ownerKey);
    } finally {
      clearTimeout(timer);
    }
  });
}

let pendingLogin: string | undefined;
export const hasLogin = (user: string) => pendingLogin === user;
export function markLogin(user?: string) {
  pendingLogin = user;
}

export function releaseNotifications() {
  markLogin();
  try {
    Notifications.clearLastNotificationResponse();
  } catch (error) {
    console.error('push.clearResponse', error);
  }
  void Notifications.dismissAllNotificationsAsync().catch((error) =>
    console.error('push.dismiss', error),
  );
  void Notifications.setBadgeCountAsync(0).catch((error) =>
    console.error('push.clearBadge', error),
  );
  void unregisterInstallation();
}

export async function prepareChannels(locale: Locale) {
  if (platform !== 'android') return;
  const zh = locale === 'zh-CN';
  const names = {
    reading: zh ? '阅读提醒' : 'Reading reminders',
    story: zh ? '互动小说与 AI 续写' : 'Stories and AI continuations',
    account: zh ? '账号与服务' : 'Account & service',
    marketing: zh ? '活动与推荐' : 'Events & recommendations',
  };
  await Promise.all(
    Object.entries(names).map(([channel, name]) =>
      Notifications.setNotificationChannelAsync(channel, {
        name,
        importance: Notifications.AndroidImportance.HIGH,
        lockscreenVisibility: Notifications.AndroidNotificationVisibility.PRIVATE,
        showBadge: true,
        sound: 'default',
      }),
    ),
  );
}

export type PushPermission = 'granted' | 'denied' | 'undetermined';
export async function notificationPermission(request = false): Promise<PushPermission> {
  const permission = request
    ? await Notifications.requestPermissionsAsync({
        ios: { allowAlert: true, allowBadge: true, allowSound: true },
      })
    : await Notifications.getPermissionsAsync();
  if (
    permission.granted ||
    permission.ios?.status === Notifications.IosAuthorizationStatus.PROVISIONAL
  )
    return 'granted';
  return permission.status === 'undetermined' ? 'undetermined' : 'denied';
}
