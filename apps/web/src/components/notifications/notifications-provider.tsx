'use client';

import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useRef,
  useState,
  type ReactNode,
} from 'react';
import { usePathname, useSearchParams } from 'next/navigation';
import { Bell } from 'lucide-react';
import Link from 'next/link';
import type { OutreachRequest, OutreachSnapshot } from '@/api-client/outreach';
import { useIdentity } from '@/components/auth/identity-provider';
import { Button } from '@/components/ui/button';
import { Dialog, DialogContent, DialogTitle, DialogDescription } from '@/components/ui/dialog';
import { useI18n } from '@/lib/i18n/provider';
import { storageKey } from '@/lib/storage-scope';
import {
  disconnectPush,
  optedIn,
  permission,
  reconcileAccount,
  request,
  subscribe,
  type Command,
  type Permission,
} from './web-push';

type NotificationsContext = {
  snapshot: OutreachSnapshot | null;
  failed: boolean;
  busy: boolean;
  status: Permission;
  command: (input: Command) => Promise<OutreachSnapshot | undefined>;
  toggle: (on: boolean) => Promise<void>;
};
const Context = createContext<NotificationsContext | null>(null);
export function useNotifications() {
  const c = useContext(Context);
  if (!c) throw new Error('NotificationsProvider is missing');
  return c;
}

function snooze(days: number) {
  try {
    localStorage.setItem(storageKey('bypage.primer.after'), String(Date.now() + days * 86400000));
  } catch (error) {
    console.error('outreach.primer.snooze', error);
  }
}

export function NotificationsProvider({ children }: { children: ReactNode }) {
  const { t, locale } = useI18n();
  const id = useIdentity().user?.id;
  const path = usePathname();
  const params = useSearchParams();
  const continuation = path === '/library' ? params.get('continuation') : null;
  const [snapshot, setSnapshot] = useState<OutreachSnapshot | null>(null);
  const [status, setStatus] = useState<Permission>('unsupported');
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState(false);
  const [primer, setPrimer] = useState(false);
  const sequence = useRef(0);
  const started = useRef(false);
  const triggered = useRef(false);
  const login = useRef(false);
  const updating = useRef(false);
  const lastPath = useRef('');

  const refresh = useCallback(
    async (renew = false) => {
      if (!id || updating.current) return;
      const seq = ++sequence.current;
      const p = permission();
      setStatus(p);
      try {
        await reconcileAccount(id);
        if (seq !== sequence.current) return;
        if (p !== 'granted' && optedIn(id)) await disconnectPush();
        let data = await request({ op: 'snapshot' }, id, locale);
        if (seq !== sequence.current) return;
        if (
          renew &&
          data.publicKey &&
          data.enabled &&
          data.preferences.push &&
          p === 'granted' &&
          optedIn(id)
        ) {
          try {
            data = await subscribe(data, locale);
          } catch (error) {
            console.error('outreach.renew', error);
          }
        }
        if (seq === sequence.current) {
          setSnapshot(data);
          setFailed(false);
        }
      } catch (error) {
        console.error('outreach.refresh', error);
        if (seq === sequence.current) setFailed(true);
      }
    },
    [id, locale],
  );

  useEffect(() => {
    if (!id) {
      void reconcileAccount().catch((error) => console.error('outreach.cleanup', error));
      return;
    }
    try {
      if (sessionStorage.getItem('bypage.login.started')) {
        login.current = true;
        sessionStorage.removeItem('bypage.login.started');
      }
    } catch (error) {
      console.error('outreach.login', error);
    }
    void refresh(true);
    const visible = () => {
      if (document.visibilityState === 'visible') void refresh();
    };
    const changed = (e: MessageEvent) => {
      if (e.data?.type === 'bypage:notifications') void refresh(e.data.renew === true);
    };
    const favorite = (e: Event) => {
      void request(
        { op: 'event', event: 'favorite', targetId: (e as CustomEvent<string>).detail },
        id,
        locale,
      ).catch((error) => console.error('outreach.favorite', error));
    };
    window.addEventListener('bypage:favorite', favorite);
    navigator.serviceWorker?.addEventListener('message', changed);
    document.addEventListener('visibilitychange', visible);
    const timer = setInterval(visible, 90000);
    return () => {
      sequence.current++;
      clearInterval(timer);
      window.removeEventListener('bypage:favorite', favorite);
      navigator.serviceWorker?.removeEventListener('message', changed);
      document.removeEventListener('visibilitychange', visible);
    };
  }, [id, locale, refresh]);

  useEffect(() => {
    if (
      !id ||
      !snapshot ||
      path.startsWith('/admin') ||
      path === '/login' ||
      path === '/android-login'
    )
      return;
    const event: OutreachRequest['event'] = path.startsWith('/read/')
      ? 'read'
      : continuation || path.startsWith('/fiction/')
        ? 'story'
        : undefined;
    const send = (name: OutreachRequest['event'], targetId?: string) => {
      void request({ op: 'event', event: name, targetId }, id, locale).catch((error) =>
        console.error('outreach.event', name, error),
      );
    };
    if (!started.current) {
      started.current = true;
      if (login.current) send('login');
      send('visit');
    }
    const location = continuation ? path + '?continuation=' + continuation : path;
    if (event && location !== lastPath.current) {
      try {
        send(event, continuation || decodeURIComponent(path.split('/')[2]));
      } catch (error) {
        console.error('outreach.path', error);
      }
    }
    lastPath.current = location;
    const rule = snapshot.primer;
    if (
      triggered.current ||
      !rule.enabled ||
      !snapshot.enabled ||
      !snapshot.publicKey ||
      !snapshot.preferences.push ||
      status !== 'default' ||
      path.startsWith('/me/notifications')
    )
      return;
    if (
      rule.trigger !== 'visit' &&
      !(rule.trigger === 'login' && login.current) &&
      rule.trigger !== event
    )
      return;
    try {
      if (Number(localStorage.getItem(storageKey('bypage.primer.after'))) > Date.now()) return;
    } catch (error) {
      console.error('outreach.primer', error);
      return;
    }
    triggered.current = true;
    snooze(rule.cooldownDays);
    setPrimer(true);
  }, [snapshot, id, path, continuation, locale, status]);

  const perform = useCallback(
    async (work: () => Promise<OutreachSnapshot>) => {
      if (!id || updating.current) return;
      updating.current = true;
      setBusy(true);
      setFailed(false);
      ++sequence.current;
      try {
        const next = await work();
        setSnapshot(next);
        return next;
      } catch (error) {
        console.error('outreach.action', error);
        setFailed(true);
      } finally {
        setStatus(permission());
        setBusy(false);
        updating.current = false;
      }
    },
    [id],
  );

  const command = useCallback(
    (input: Command) =>
      perform(async () => {
        const next = await request(input, id!, locale);
        if (input.cursor && snapshot) {
          const seen = new Set(snapshot.messages.map((m) => m.deliveryId));
          return {
            ...next,
            messages: [
              ...snapshot.messages,
              ...next.messages.filter((m) => !seen.has(m.deliveryId)),
            ],
          };
        }
        return next;
      }),
    [perform, id, locale, snapshot],
  );

  async function toggle(on: boolean) {
    if (!snapshot || !id) return;
    const result = await perform(async () => {
      if (!on) {
        await disconnectPush();
        return request({ op: 'snapshot' }, id, locale);
      }
      const grant = permission() === 'granted' ? 'granted' : await Notification.requestPermission();
      if (grant !== 'granted') return snapshot;
      return subscribe(snapshot, locale);
    });
    if (result) setPrimer(false);
  }

  return (
    <Context.Provider value={{ snapshot, status, failed, busy, command, toggle }}>
      {children}
      {snapshot && primer && (
        <Dialog open onOpenChange={setPrimer}>
          <DialogContent className="sm:max-w-sm">
            <Bell className="mb-5 text-primary" size={28} />
            <DialogTitle>{snapshot.primer.title}</DialogTitle>
            <DialogDescription className="mt-3 whitespace-pre-wrap leading-6">
              {snapshot.primer.body}
            </DialogDescription>
            <Link
              href="/privacy"
              onClick={() => setPrimer(false)}
              className="mt-2 inline-block text-xs text-primary underline"
            >
              {t('隐私说明')}
            </Link>
            {failed && (
              <p className="mt-2 text-sm text-destructive" role="alert">
                {t('操作没有完成，请重试。')}
              </p>
            )}
            <div className="mt-5 flex flex-wrap justify-end gap-2">
              <Button variant="ghost" onClick={() => setPrimer(false)}>
                {snapshot.primer.dismiss}
              </Button>
              <Button disabled={busy} onClick={() => void toggle(true)}>
                {snapshot.primer.accept}
              </Button>
            </div>
          </DialogContent>
        </Dialog>
      )}
    </Context.Provider>
  );
}
