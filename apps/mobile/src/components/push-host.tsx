import { createContext, useContext, useEffect, useMemo, useRef, useSyncExternalStore } from 'react';
import { Alert, AppState, Linking } from 'react-native';
import * as Notifications from 'expo-notifications';
import Storage from 'expo-sqlite/kv-store';
import type {
  NotificationPayload,
  OutreachRequest,
  OutreachSnapshot,
  Preferences,
} from '@/api-client/outreach';
import { accountSnapshot, useAccount } from '../adapters/account';
import { type Action, outreach } from '../adapters/outreach';
import {
  hasLogin,
  markLogin,
  notificationPermission,
  prepareChannels,
  registerInstallation,
  unregisterInstallation,
  type PushPermission,
} from '../adapters/push-device';
import type { Locale } from '../i18n';

type Scene = {
  screen: string;
  bookId?: string;
  navigate: (target: NotificationPayload, user: string) => void;
  inbox: () => void;
};
type State = {
  data?: OutreachSnapshot;
  permission?: PushPermission;
  error?: boolean;
  deviceError?: boolean;
  pending?: boolean;
};
type Trigger = NonNullable<OutreachRequest['event']>;
const primerKey = 'bypage.push.prompt';
const handled = new Set<string>();
let lastVisit: string | undefined;

function createPush(user: string, revision: number, locale: Locale, scene: () => Scene) {
  let state: State = {};
  let controller: AbortController | undefined;
  let serial = Promise.resolve();
  let tokenRevision = 0;
  let requesting = false;
  let tokenInFlight = false;
  let registeredDevice: string | undefined;
  let readingStory: string | undefined;
  let prompting = false;
  const listeners = new Set<() => void>();
  function current() {
    const account = accountSnapshot();
    return (
      !!controller &&
      !controller.signal.aborted &&
      account.revision === revision &&
      !account.busy &&
      account.verified &&
      account.session?.user.id === user
    );
  }
  function publish(change: Partial<State>) {
    if (!current()) return;
    state = { ...state, ...change };
    for (const listener of listeners) listener();
  }

  // Each mutation returns a full snapshot. Keep responses ordered so that an
  // older read receipt cannot overwrite a newer preference or unread count.
  function send(action: Action) {
    const active = controller;
    const next = serial.then(async () => {
      if (!active || active.signal.aborted || !current()) return;
      const data = await outreach(action, user, revision, locale, active.signal);
      if (active.signal.aborted || !current()) return;
      const previous = state.data;
      if (previous && action.cursor) {
        const ids = new Set(previous.messages.map((item) => item.deliveryId));
        data.messages = previous.messages.concat(
          data.messages.filter((item) => !ids.has(item.deliveryId)),
        );
      } else if (previous && action.op !== 'snapshot') {
        const ids = new Set(data.messages.map((item) => item.deliveryId));
        const more = previous.messages
          .filter((item) => !ids.has(item.deliveryId))
          .filter((item) => !(action.op === 'delete' && action.id === item.deliveryId))
          .map((item) =>
            !item.readAt &&
            (action.op === 'readAll' ||
              ((action.op === 'read' || action.op === 'open') && action.id === item.deliveryId))
              ? { ...item, readAt: new Date().toISOString() }
              : item,
          );
        if (more.length) {
          data.messages.push(...more);
          data.cursor = previous.cursor;
        }
      }
      publish({ data, error: false });
      if (previous?.unread !== data.unread)
        void Notifications.setBadgeCountAsync(data.unread).catch((error) =>
          console.error('push.badge', error),
        );
      return data;
    });
    const result = next.catch((error) => {
      if (active && !active.signal.aborted) {
        console.error('push.' + action.op, error);
        publish({ error: true });
      }
      return undefined;
    });
    serial = result.then(() => undefined);
    return result;
  }

  async function sync(ask = false, rotated?: Notifications.DevicePushToken) {
    const epoch = ++tokenRevision;
    const valid = () => current() && epoch === tokenRevision;
    try {
      await prepareChannels(locale);
      if (!valid()) return;
      const permission = await notificationPermission(ask);
      if (!valid()) return;
      publish({ permission, deviceError: false });
      if (!state.data) return;
      if (!state.data.enabled || !state.data.preferences.push || permission !== 'granted') {
        registeredDevice = undefined;
        await unregisterInstallation();
        if (valid() && state.data.registered)
          publish({ data: { ...state.data, registered: false } });
        return;
      }
      let device = rotated;
      if (!device) {
        tokenInFlight = true;
        try {
          device = await Notifications.getDevicePushTokenAsync();
        } finally {
          tokenInFlight = false;
        }
      }
      if (!valid()) return;
      const registration = JSON.stringify([
        device.data,
        Intl.DateTimeFormat().resolvedOptions().timeZone,
      ]);
      if (state.data.registered && registeredDevice === registration) return;
      const nativeToken = device.type === 'android' ? device.data : undefined;
      // Android talks directly to FCM. Registration should not depend on Expo connectivity.
      const token = nativeToken
        ? undefined
        : (await Notifications.getExpoPushTokenAsync({ devicePushToken: device })).data;
      if (!valid()) return;
      await registerInstallation(user, valid, async () => {
        const data = await send({ op: 'register', token, nativeToken });
        if (valid() && data?.registered) registeredDevice = registration;
      });
    } catch (error) {
      console.error('push.sync', error);
      if (valid()) publish({ deviceError: true });
    }
  }

  async function update(preferences: Partial<Preferences>) {
    if (requesting || !current()) return;
    requesting = true;
    publish({ pending: true });
    try {
      const data = await send({ op: 'settings', preferences });
      if (!data || !current()) return;
      if (preferences.push && state.permission === 'denied') await Linking.openSettings();
      else if (preferences.push !== undefined) await sync(preferences.push);
    } catch (error) {
      console.error('push.settings', error);
      publish({ deviceError: true });
    } finally {
      requesting = false;
      publish({ pending: false });
    }
  }
  async function enable() {
    if (!current()) return;
    if (!state.data?.preferences.push) return update({ push: true });
    if (state.permission === 'denied') {
      await Linking.openSettings().catch((error) => {
        console.error('push.openSettings', error);
        publish({ deviceError: true });
      });
    } else await sync(true);
  }
  async function primer(event: Trigger, data: OutreachSnapshot) {
    const prompt = data.primer;
    if (
      !current() ||
      prompting ||
      !data.enabled ||
      !prompt.enabled ||
      prompt.trigger !== event ||
      !data.preferences.push ||
      data.registered ||
      AppState.currentState !== 'active'
    )
      return;
    prompting = true;
    try {
      const last = Number(Storage.getItemSync(primerKey));
      if (Date.now() - last < prompt.cooldownDays * 86400000) return;
      await prepareChannels(locale);
      if ((await notificationPermission()) !== 'undetermined' || !current()) return;
      Storage.setItemSync(primerKey, String(Date.now()));
      Alert.alert(prompt.title, prompt.body, [
        { text: prompt.dismiss, style: 'cancel' },
        { text: prompt.accept, onPress: () => void enable() },
      ]);
    } catch (error) {
      console.error('push.primer', error);
    } finally {
      prompting = false;
    }
  }
  async function event(event: Trigger, targetId?: string) {
    if (event === 'story') readingStory = targetId;
    const data = await send({ op: 'event', event, targetId });
    if (data) {
      if (event === 'login' && hasLogin(user)) markLogin();
      await primer(event, data);
    }
    return data;
  }
  async function open(id: string, via: 'push' | 'inbox' = 'inbox') {
    const result = await send({ op: 'open', id, via });
    if (!result || !current()) return false;
    // Never follow the native payload directly. Only the account-authorized
    // delivery may supply the destination and the app only uses internal routes.
    if (result.opened?.deliveryId === id) scene().navigate(result.opened, user);
    else scene().inbox();
    return true;
  }
  function payload(notification: Notifications.Notification) {
    const data = notification.request.content.data;
    return current() &&
      data?.schema === 1 &&
      data.userId === user &&
      typeof data.deliveryId === 'string' &&
      data.deliveryId
      ? data
      : undefined;
  }
  async function respond(response: Notifications.NotificationResponse | null) {
    if (
      !response ||
      !current() ||
      response.actionIdentifier !== Notifications.DEFAULT_ACTION_IDENTIFIER
    )
      return;
    const data = payload(response.notification);
    if (!data) {
      Notifications.clearLastNotificationResponse();
      return;
    }
    const id = String(data.deliveryId);
    if (handled.has(id)) return;
    handled.add(id);
    if (handled.size > 50) handled.delete(handled.values().next().value!);
    if (!(await open(id, 'push'))) {
      if (!current()) {
        handled.delete(id);
        return;
      }
      scene().inbox();
    }
    if (
      Notifications.getLastNotificationResponse()?.notification.request.content.data?.deliveryId ===
      id
    )
      Notifications.clearLastNotificationResponse();
  }
  function canDisplay(notification: Notifications.Notification) {
    const data = payload(notification);
    if (!data || !state.data?.enabled || !state.data.preferences.push) return false;
    if (
      !['story', 'reading', 'marketing', 'account'].includes(String(data.category)) ||
      !state.data.preferences[data.category as keyof Preferences]
    )
      return false;
    const { screen, bookId } = scene();
    if (screen === 'notifications') return false;
    if (data.target === 'book' && screen === 'reader' && data.targetId === bookId) return false;
    return !(
      data.target === 'story' &&
      (screen === 'continuation_reader' || screen === 'fiction_reader') &&
      (!data.targetId || (data.storySaveId || data.targetId) === readingStory)
    );
  }

  async function resume() {
    if (!current() || requesting) return;
    void unregisterInstallation(user);
    if (hasLogin(user)) await event('login');
    if (!current()) return;
    const sessionId = accountSnapshot().session?.sessionId;
    const visit = lastVisit !== sessionId;
    const data = visit ? await event('visit') : await send({ op: 'snapshot' });
    if (!data || !current()) return;
    lastVisit = sessionId;
    void sync();
  }

  return {
    get: () => state,
    subscribe(listener: () => void) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    inbox: () => scene().inbox(),
    update,
    enable,
    event,
    open,
    send,
    resume,
    start() {
      controller = new AbortController();
      Notifications.setNotificationHandler({
        handleNotification: async (notification) => {
          const show = canDisplay(notification);
          return {
            shouldShowBanner: show,
            shouldShowList: show,
            shouldSetBadge: false,
            shouldPlaySound: show,
          };
        },
        handleError: (_, error) => console.error('push.foreground', error),
      });
      const response = (item: Notifications.NotificationResponse | null) =>
        void respond(item).catch((error) => console.error('push.response', error));
      const subscriptions = [
        Notifications.addNotificationResponseReceivedListener(response),
        Notifications.addNotificationReceivedListener((notification) => {
          const data = payload(notification);
          if (data) void send({ op: 'received', id: String(data.deliveryId) });
        }),
        Notifications.addNotificationsDroppedListener(() => void send({ op: 'snapshot' })),
        Notifications.addPushTokenListener((device) => {
          if (!tokenInFlight && current() && state.data?.preferences.push) void sync(false, device);
        }),
        AppState.addEventListener('change', (status) => {
          if (status === 'background') lastVisit = undefined;
          if (status === 'active') {
            response(Notifications.getLastNotificationResponse());
            void resume();
          }
        }),
      ];
      response(Notifications.getLastNotificationResponse());
      void resume();
      return () => {
        controller?.abort();
        subscriptions.forEach((s) => s.remove());
        Notifications.setNotificationHandler(null);
      };
    },
  };
}

export const Push = createContext<ReturnType<typeof createPush>>(null!);
export const usePush = () => useContext(Push);
export function useInbox() {
  const push = usePush();
  return useSyncExternalStore(push.subscribe, push.get, push.get);
}

export function usePushHost({
  ready,
  locale,
  ...scene
}: Scene & { ready: boolean; locale: Locale }) {
  const account = useAccount();
  const user = account.session?.user.id;
  const latest = useRef(scene);
  latest.current = scene;
  const client = useMemo(
    () => createPush(user || '', account.revision, locale, () => latest.current),
    [user, account.revision, locale],
  );
  useEffect(() => {
    if (!ready || !account.origin || account.loading || account.busy) return;
    if (!user) {
      const cleanup = () => void unregisterInstallation();
      cleanup();
      const retry = AppState.addEventListener('change', (status) => {
        if (status === 'active') cleanup();
      });
      return () => retry.remove();
    }
    if (account.verified) return client.start();
  }, [ready, account.origin, account.loading, account.busy, account.verified, user, client]);
  useEffect(() => {
    if (scene.screen === 'notifications' && account.verified && ready)
      void client.send({ op: 'snapshot' });
  }, [scene.screen, account.verified, ready, client]);
  return client;
}
