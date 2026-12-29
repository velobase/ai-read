'use client';

import { useEffect, useRef, useState } from 'react';
import { LoaderCircle } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { apiFetch } from '@/lib/api-fetch';
import type { MessageKey } from '@/lib/i18n/messages';
import { useI18n } from '@/lib/i18n/provider';

const errors: Record<string, MessageKey> = {
  reauth_required: '请退出后重新使用 Apple 登录，再绑定其他邮箱。',
  invalid_email: '请输入有效的邮箱地址。',
  invalid_code: '验证码不正确，请重试。',
  code_expired: '验证码已过期，请重新发送。',
  too_many_attempts: '尝试次数过多，请重新发送验证码。',
  rate_limited: '当前请求较多，请稍后重试。',
  account_changed: '账号已变更，请重新登录。',
  email_taken: '这个邮箱已绑定其他账号。',
  auth_unavailable: '登录服务暂时不可用，请稍后再试。',
};

function codeDigits(value: string) {
  // Accept spaced pasted codes, full-width digits and Arabic keyboards.
  return value
    .normalize('NFKC')
    .replace(/[٠-٩۰-۹]/g, (digit) => String(digit.charCodeAt(0) % 16))
    .replace(/\D/g, '')
    .slice(0, 6);
}

export function EmailCodeForm({
  accountEmail,
  onCancel,
  onComplete,
  onLinkRequired,
}: {
  accountEmail?: string;
  onCancel: () => void;
  onComplete: (email: string) => void;
  onLinkRequired?: () => void;
}) {
  const { t, locale } = useI18n();
  const binding = accountEmail !== undefined;
  const relay = accountEmail?.toLowerCase().endsWith('@privaterelay.appleid.com');
  const editable = !binding || relay;
  const [email, setEmail] = useState(relay ? '' : (accountEmail ?? ''));
  const [challengeId, setChallengeId] = useState('');
  const [code, setCode] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const pending = useRef<AbortController | null>(null);
  const [cooldown, setCooldown] = useState<{ address: string; until: number }>();
  const [seconds, setSeconds] = useState(0);
  const address = email.trim().toLowerCase();
  const wait = cooldown?.address === address ? seconds : 0;

  useEffect(() => () => pending.current?.abort(), []);
  useEffect(() => {
    if (!cooldown) return;
    const timer = window.setInterval(() => {
      const remaining = Math.max(0, Math.ceil((cooldown.until - Date.now()) / 1000));
      setSeconds(remaining);
      if (!remaining) clearInterval(timer);
    }, 1000);
    return () => clearInterval(timer);
  }, [cooldown]);

  async function submit(digits?: string) {
    const verify = digits !== undefined;
    if (pending.current || (verify ? digits.length !== 6 : !address || wait > 0)) return;
    const request = new AbortController();
    pending.current = request;
    setBusy(true);
    setError('');
    try {
      const base = binding ? '/api/account/email/bind' : '/api/auth/email';
      const response = await apiFetch(base + (verify ? '/verify' : '/send'), {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        signal: request.signal,
        redirect: 'error',
        body: JSON.stringify(verify ? { challengeId, code: digits } : { email: address, locale }),
      });
      const result = await response.json();
      if (request.signal.aborted) return;
      if (Number.isFinite(result.retryAfter) && result.retryAfter > 0) {
        setSeconds(result.retryAfter);
        setCooldown({ address, until: Date.now() + result.retryAfter * 1000 });
      }
      if (!response.ok) {
        if (result.error === 'account_link_required' && onLinkRequired) {
          onLinkRequired();
          return;
        }
        setError(result.error || 'request_failed');
        if (verify) {
          setCode('');
          if (
            ['code_expired', 'too_many_attempts', 'account_changed', 'email_taken'].includes(
              result.error,
            )
          )
            setChallengeId('');
        }
        if (result.error === 'auth_unavailable' && response.status === 403) onCancel();
        if (
          result.error === 'account_changed' ||
          result.error === 'auth_unavailable' ||
          response.status === 401
        )
          window.dispatchEvent(new Event('ai-read-identity-refresh'));
      } else if (verify && result.ok === true) {
        onComplete(address);
        return;
      } else if (!verify && typeof result.challengeId === 'string' && result.challengeId) {
        setEmail(address);
        setCode('');
        setChallengeId(result.challengeId);
      } else {
        setError('request_failed');
      }
    } catch (cause) {
      if (request.signal.aborted) return;
      console.error('email.verification', cause);
      setError('request_failed');
    }
    pending.current = null;
    setBusy(false);
  }

  const resend = wait > 0 ? t('{seconds} 秒后重发', { seconds: wait }) : t('重新发送');
  return (
    <form
      className="w-full text-center"
      aria-busy={busy}
      onSubmit={(event) => {
        event.preventDefault();
        void submit(challengeId ? code : undefined);
      }}
    >
      {challengeId ? (
        <>
          <p role="status" className="mb-3 text-sm leading-6 break-all text-muted-foreground">
            {t('验证码已发送至 {email}', { email })}
          </p>
          <Input
            key={challengeId}
            autoFocus
            required
            name="code"
            dir="ltr"
            inputMode="numeric"
            autoComplete="one-time-code"
            pattern="[0-9]{6}"
            className="h-12 text-center text-base font-medium tabular-nums tracking-[0.35em] placeholder:tracking-normal"
            aria-label={t('6 位验证码')}
            placeholder={t('6 位验证码')}
            readOnly={busy}
            value={code}
            onChange={(event) => {
              const digits = codeDigits(event.target.value);
              setError('');
              setCode(digits);
              if (digits.length === 6) void submit(digits);
            }}
          />
        </>
      ) : (
        <>
          {relay && (
            <p className="mb-3 text-sm text-muted-foreground">{t('你可以改填常用邮箱。')}</p>
          )}
          <Input
            key="email"
            autoFocus={editable}
            required
            type="email"
            name="email"
            autoComplete="email"
            autoCapitalize="none"
            spellCheck={false}
            dir="ltr"
            className="h-12 text-base"
            aria-label={t('邮箱')}
            placeholder={t('邮箱')}
            readOnly={busy || !editable}
            value={email}
            onChange={(event) => {
              setError('');
              setEmail(event.target.value);
            }}
          />
          {!binding && (
            <p className="mt-2 text-xs leading-5 text-muted-foreground">
              {t('新邮箱验证后会自动创建账号。')}
            </p>
          )}
        </>
      )}
      {error && (
        <p role="alert" className="mt-3 text-sm leading-6 text-destructive">
          {t(errors[error] || '请求失败，请重试。')}
        </p>
      )}
      <Button
        type="submit"
        className="mt-3 h-11 w-full rounded-full"
        disabled={busy || (challengeId ? code.length !== 6 : !address || wait > 0)}
      >
        {busy && <LoaderCircle aria-hidden size={16} className="animate-spin" />}
        {challengeId ? (binding ? t('绑定邮箱') : t('登录')) : wait ? resend : t('发送验证码')}
      </Button>
      <div className="mt-1 flex flex-wrap justify-center gap-x-5 text-xs text-muted-foreground">
        {challengeId && (
          <button
            type="button"
            className="min-h-11 enabled:hover:text-foreground"
            disabled={busy || wait > 0}
            onClick={() => void submit()}
          >
            {resend}
          </button>
        )}
        {challengeId && editable && (
          <button
            type="button"
            className="min-h-11 hover:text-foreground"
            disabled={busy}
            onClick={() => {
              setChallengeId('');
              setError('');
              setCode('');
            }}
          >
            {t('更换邮箱')}
          </button>
        )}
        <button
          type="button"
          className="min-h-11 hover:text-foreground"
          disabled={busy}
          onClick={onCancel}
        >
          {t('取消')}
        </button>
      </div>
    </form>
  );
}
