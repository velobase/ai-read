'use client';

import Link from 'next/link';
import { useRouter, useSearchParams } from 'next/navigation';
import { useEffect, useRef, useState } from 'react';
import { Bell, BellOff, CheckCheck, ChevronRight, MailOpen, Trash2 } from 'lucide-react';
import { categories, type NotificationPayload, type Preferences } from '@/api-client/outreach';
import { useIdentity } from '@/components/auth/identity-provider';
import { LibraryShell, PageHeading } from '@/components/library/library-ui';
import { continuationPath, storyPath } from '@/components/reader/continuation/common';
import { Button } from '@/components/ui/button';
import { useI18n } from '@/lib/i18n/provider';
import { useNotifications } from './notifications-provider';

const inbox = '/me/notifications';
const labels = {
  reading: '阅读提醒',
  story: '互动小说与 AI 续写提醒',
  account: '账号消息',
  marketing: '活动与优惠',
  email: '邮件通知',
  inbox: '站内信',
  push: '所有设备推送',
  preview: '显示通知预览',
} as const;

function destination({ target, targetId, storySaveId, isContinuation }: NotificationPayload) {
  const id = targetId && targetId !== '.' && targetId !== '..' ? encodeURIComponent(targetId) : '';
  switch (target) {
    case 'home':
      return '/';
    case 'library':
      return '/library';
    case 'story':
      if (isContinuation) return storySaveId ? continuationPath(storySaveId) : '/library';
      if (storySaveId) return storyPath(storySaveId);
      return id ? '/fiction?story=' + id : '/fiction';
    case 'book':
      return id ? '/read/' + id : '/library';
    case 'billing':
      return '/me/billing';
    case 'settings':
      return inbox + '?settings=1';
    default:
      return inbox;
  }
}

function PreferencesPanel() {
  const { t } = useI18n();
  const { snapshot: d, busy, status, toggle, command } = useNotifications();
  if (!d) return null;
  const unavailable = !d.enabled || !d.publicKey;
  const reason =
    status === 'unsupported'
      ? t('当前浏览器不支持推送。使用 iPhone 或 iPad 时，请先将网站添加到主屏幕并从那里打开。')
      : status === 'denied'
        ? t('请在网站权限中开启通知。')
        : unavailable
          ? t('推送服务暂不可用')
          : '';
  const preference = (key: keyof Preferences) => (
    <label className="settings-row cursor-pointer" key={key}>
      <span className="flex-1">{t(labels[key])}</span>
      <input
        type="checkbox"
        role="switch"
        className="size-5 accent-primary"
        checked={d.preferences[key]}
        disabled={busy}
        onChange={(e) => void command({ op: 'settings', preferences: { [key]: e.target.checked } })}
      />
    </label>
  );
  return (
    <>
      <div className="settings-group">
        {preference('push')}
        <label className="settings-row cursor-pointer">
          <span className="flex-1">
            {t('浏览器推送')}
            {reason && (
              <span className="mt-1 block text-xs leading-5 text-muted-foreground">{reason}</span>
            )}
          </span>
          <input
            type="checkbox"
            role="switch"
            className="size-5 accent-primary"
            disabled={busy || (!d.registered && (!d.preferences.push || !!reason))}
            checked={d.registered && status === 'granted'}
            onChange={(e) => void toggle(e.target.checked)}
          />
        </label>
        {preference('preview')}
        {preference('inbox')}
        {preference('email')}
      </div>
      <div className="settings-group">{categories.map(preference)}</div>
      <Link href="/privacy" className="text-xs text-primary underline">
        {t('隐私说明')}
      </Link>
    </>
  );
}

function Inbox() {
  const { t, date } = useI18n();
  const { snapshot: d, command, busy } = useNotifications();
  const router = useRouter();
  const [unread, setUnread] = useState(false);
  if (!d) return null;
  const messages = d.messages.filter((m) => !unread || !m.readAt);
  return (
    <>
      <div className="my-4 flex flex-wrap items-center justify-between gap-2">
        <button
          className="flex items-center gap-2 rounded-full px-3 py-1.5 text-sm aria-pressed:bg-primary aria-pressed:text-white"
          aria-pressed={unread}
          onClick={() => setUnread(!unread)}
        >
          {t('未读')} · {d.unread}
        </button>
        <Button
          variant="ghost"
          size="sm"
          disabled={busy || !d.unread}
          onClick={() => void command({ op: 'readAll' })}
        >
          <CheckCheck size={15} />
          {t('全部已读')}
        </Button>
      </div>
      {messages.length === 0 && !d.cursor && (
        <div className="settings-form-card flex flex-col items-center gap-4 text-sm text-muted-foreground">
          <BellOff size={24} />
          {t('暂无新消息')}
        </div>
      )}
      {messages.map((m) => (
        <article key={m.deliveryId} className="settings-form-card mb-3">
          <div className="flex items-center gap-2 text-xs text-muted-foreground">
            {!m.readAt && (
              <span aria-label={t('未读')} className="size-2 rounded-full bg-primary" />
            )}
            <span>{t(labels[m.category])}</span>
            <time className="ms-auto" dateTime={m.createdAt}>
              {date(m.createdAt, { dateStyle: 'medium', timeStyle: 'short' })}
            </time>
          </div>
          <button
            className="mt-3 w-full text-start [overflow-wrap:anywhere]"
            disabled={busy}
            onClick={async () => {
              const res = await command({ op: 'open', id: m.deliveryId, via: 'inbox' });
              if (res?.opened) router.push(destination(res.opened));
            }}
          >
            <strong className={m.readAt ? 'font-medium' : 'font-semibold'}>{m.title}</strong>
            <span className="mt-1 block whitespace-pre-wrap text-sm leading-6 text-muted-foreground">
              {m.body}
            </span>
            {m.ctaLabel && (
              <span className="mt-2 flex items-center gap-1 text-sm text-primary">
                {m.ctaLabel}
                <ChevronRight size={14} className="rtl:rotate-180" />
              </span>
            )}
          </button>
          <div className="mt-2 flex justify-end gap-2">
            {!m.readAt && (
              <Button
                variant="ghost"
                size="sm"
                disabled={busy}
                onClick={() => void command({ op: 'read', id: m.deliveryId })}
              >
                <MailOpen size={14} />
                {t('标记已读')}
              </Button>
            )}
            <Button
              variant="ghost"
              size="icon-sm"
              aria-label={t('删除消息')}
              disabled={busy}
              onClick={() => {
                if (confirm(t('删除消息') + '?')) void command({ op: 'delete', id: m.deliveryId });
              }}
            >
              <Trash2 size={14} />
            </Button>
          </div>
        </article>
      ))}
      {d.cursor && (
        <Button
          className="w-full"
          variant="ghost"
          disabled={busy}
          onClick={() => void command({ op: 'snapshot', cursor: d.cursor! })}
        >
          {t('加载更多消息')}
        </Button>
      )}
    </>
  );
}

export function NotificationsPage() {
  const { t } = useI18n();
  const { user } = useIdentity();
  const { failed, snapshot, command, busy } = useNotifications();
  const params = useSearchParams();
  const router = useRouter();
  const settings = params.get('settings') === '1';
  const delivery = params.get('deliveryId');
  const via = params.get('utm_campaign') ? 'email' : 'push';
  const last = useRef<string | null>(null);
  useEffect(() => {
    if (!delivery || !snapshot || busy || last.current === delivery) return;
    last.current = delivery;
    void command({ op: 'open', id: delivery, via }).then((result) => {
      if (result?.opened) router.replace(destination(result.opened));
    });
  }, [busy, delivery, command, snapshot, router, via]);
  const retry = () => {
    last.current = null;
    void command({ op: 'snapshot' });
  };
  return (
    <LibraryShell hideNavigation>
      <main className="profile-page">
        <PageHeading back="/me" title={t('通知中心')}>
          <Bell size={20} />
        </PageHeading>
        {!user ? (
          <Button asChild>
            <Link href={'/login?returnTo=' + encodeURIComponent(inbox + '?' + params.toString())}>
              {t('登录 ByPage · 逐页')}
            </Link>
          </Button>
        ) : (
          <>
            <nav className="mb-4 flex gap-2 rounded-full bg-white p-1.5 text-sm">
              {[false, true].map((value) => (
                <Link
                  key={String(value)}
                  href={value ? inbox + '?settings=1' : inbox}
                  aria-current={settings === value ? 'page' : undefined}
                  className="flex-1 rounded-full py-2.5 text-center text-muted-foreground aria-[current=page]:bg-primary aria-[current=page]:text-white"
                >
                  {value ? t('通知偏好') : t('站内信')}
                </Link>
              ))}
            </nav>
            {failed && (
              <div role="alert" className="mb-3 text-sm text-destructive">
                {snapshot ? t('操作没有完成，请重试。') : t('暂时无法加载消息，请重试。')}
                <Button variant="link" disabled={busy} onClick={retry}>
                  {t('重试')}
                </Button>
              </div>
            )}
            {!snapshot && !failed && (
              <p role="status" className="text-sm text-muted-foreground">
                {t('正在读取…')}
              </p>
            )}
            {settings ? <PreferencesPanel /> : <Inbox />}
          </>
        )}
      </main>
    </LibraryShell>
  );
}
