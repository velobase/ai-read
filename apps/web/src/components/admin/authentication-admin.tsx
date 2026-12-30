'use client';

import { useState, type FormEvent } from 'react';
import { Save } from 'lucide-react';
import { Switch } from 'radix-ui';
import { apiFetch } from '@/lib/api-fetch';
import type { readEmailSettings } from '@/lib/server/email-settings';
import { useAdminLanguage } from './admin-language';

type Settings = Awaited<ReturnType<typeof readEmailSettings>>;

export function AuthenticationAdmin({ initial }: { initial: Settings }) {
  const t = useAdminLanguage();
  const [saved, setSaved] = useState(initial);
  const [draft, setDraft] = useState(initial);
  const [status, setStatus] = useState<'idle' | 'saving' | 'saved' | 'conflict' | 'error'>('idle');
  const [error, setError] = useState('');
  const locked = status === 'saving' || status === 'conflict';
  const dirty =
    draft.loginEnabled !== saved.loginEnabled ||
    draft.androidLoginEnabled !== saved.androidLoginEnabled ||
    draft.bindingEnabled !== saved.bindingEnabled;
  const options = [
    {
      key: 'loginEnabled',
      title: t('Web 和 iOS 邮箱登录', 'Email sign-in on web and iOS'),
      description: t(
        '允许网页和 iOS 用户通过邮箱验证码注册或登录。',
        'Allow sign-up and sign-in by email on the web and iOS.',
      ),
    },
    {
      key: 'androidLoginEnabled',
      title: t('Android 邮箱登录', 'Email sign-in on Android'),
      description: t(
        '允许 Android 用户通过邮箱验证码注册或登录，包括 Google Play 审核账号。',
        'Allow sign-up and sign-in by email on Android, including the Google Play review account.',
      ),
    },
    {
      key: 'bindingEnabled',
      title: t('绑定邮箱', 'Link an email address'),
      description: t(
        '允许已登录的用户验证并关联邮箱。关闭后保留已绑定的邮箱。',
        'Let signed-in users verify and link an email address. Existing links are kept when this is off.',
      ),
    },
  ] as const;

  async function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (locked || !dirty) return;
    setStatus('saving');
    const { loginEnabled, androidLoginEnabled, bindingEnabled, version } = draft;
    const failed = t('保存失败，请重试。', 'Could not save. Try again.');
    try {
      const response = await apiFetch('/api/admin/authentication', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ loginEnabled, androidLoginEnabled, bindingEnabled, version }),
      });
      if (response.status === 409) {
        setStatus('conflict');
        return;
      }
      if (!response.ok) {
        const message =
          response.status === 403
            ? t('需要管理员权限。', 'Administrator access required.')
            : failed;
        setError([message, response.headers.get('X-Request-Id')].filter(Boolean).join(' · '));
        setStatus('error');
        return;
      }
      const next: Settings = await response.json();
      setSaved(next);
      setDraft(next);
      setStatus('saved');
    } catch (cause) {
      console.error('admin.authentication.save', cause);
      setError(failed);
      setStatus('error');
    }
  }

  return (
    <form className="max-w-3xl" onSubmit={save}>
      <header className="admin-heading">
        <h1>{t('登录设置', 'Sign-in settings')}</h1>
        <button type="submit" className="admin-button admin-primary" disabled={locked || !dirty}>
          <Save size={15} />
          {status === 'saving' ? t('保存中…', 'Saving…') : t('保存', 'Save')}
        </button>
      </header>
      <p className="admin-note">
        {t(
          '邮箱登录按平台控制，绑定邮箱对所有平台生效。现有账号和登录状态保持不变，Apple 和 Google 登录不受影响。',
          'Email sign-in is platform-specific. Email linking applies to all platforms. Existing accounts, active sessions, and Apple and Google sign-in are unaffected.',
        )}
      </p>
      {!saved.configured && (
        <p className="admin-inset admin-warning mt-4" role="status">
          {t(
            '服务器尚未配置完整的邮件发送服务，邮箱登录和绑定均不可用。',
            'Email sign-in and linking are unavailable until the outgoing email service is configured.',
          )}
        </p>
      )}
      {options.map(({ key, title, description }) => (
        <section key={key} className="admin-section flex items-center justify-between gap-5">
          <div className="grid gap-1">
            <h2 id={key}>{title}</h2>
            <p id={key + '-info'} className="admin-note">
              {description}
            </p>
          </div>
          <div className="flex shrink-0 items-center gap-2">
            <span className="admin-subtle">{draft[key] ? t('开启', 'On') : t('关闭', 'Off')}</span>
            <Switch.Root
              aria-labelledby={key}
              aria-describedby={key + '-info'}
              className="h-6 w-11 rounded-full bg-[var(--subtle)] p-1 transition-colors data-[state=checked]:bg-[var(--strong)]"
              checked={draft[key]}
              disabled={locked || (!saved.configured && !saved[key])}
              onCheckedChange={(checked) => {
                setDraft({ ...draft, [key]: checked });
                setStatus('idle');
              }}
            >
              <Switch.Thumb className="block size-4 rounded-full bg-[var(--canvas)] transition-transform data-[state=checked]:translate-x-5" />
            </Switch.Root>
          </div>
        </section>
      ))}
      {status === 'conflict' && (
        <div className="admin-message admin-actions mt-4" role="alert">
          {t(
            '其他管理员已更新设置，请刷新后重新修改。',
            'Settings changed elsewhere. Refresh before editing.',
          )}
          <button type="button" className="admin-button" onClick={() => window.location.reload()}>
            {t('刷新', 'Refresh')}
          </button>
        </div>
      )}
      {status === 'error' && (
        <p className="admin-message mt-4" role="alert">
          {error}
        </p>
      )}
      {status === 'saved' && (
        <p className="admin-message mt-4" role="status">
          {t('已保存。', 'Saved.')}
        </p>
      )}
    </form>
  );
}
