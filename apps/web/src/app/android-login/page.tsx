'use client';

import { apiFetch } from '@/lib/api-fetch';
import { useEffect, useRef, useState } from 'react';
import { signIn, signOut } from 'next-auth/react';
import { useSearchParams } from 'next/navigation';
import { useIdentity } from '@/components/auth/identity-provider';
import { useI18n } from '@/lib/i18n/provider';
import { Button } from '@/components/ui/button';
import project from '../../../../../expo-project.json';

const { androidPackage } = project;
const opaque = /^[A-Za-z0-9_-]{43}$/;

export default function AndroidLogin() {
  const { locale } = useI18n();
  const zh = locale.startsWith('zh');
  const { user, enabled, providers } = useIdentity();
  const params = useSearchParams();
  const provider = params.get('provider');
  const state = params.get('state') || '';
  const challenge = params.get('code_challenge') || '';
  const valid =
    enabled &&
    (provider === 'apple' || provider === 'google') &&
    providers?.includes(provider) &&
    opaque.test(state) &&
    opaque.test(challenge);
  const label = provider === 'apple' ? 'Apple' : 'Google';
  const redirectTo =
    '/android-login?' +
    new URLSearchParams({
      provider: provider || '',
      state,
      code_challenge: challenge,
    });
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const [intent, setIntent] = useState('');
  const started = useRef(false);
  const failure = zh ? '未能登录，请返回应用重试。' : 'Return to the app and try signing in again.';

  useEffect(() => {
    if (user || !valid || !provider || started.current) return;
    started.current = true;
    void signIn(provider, { redirectTo }).catch((cause) => {
      console.error('android.signin', cause);
      setError(failure);
    });
  }, [user, valid, provider, redirectTo, failure]);

  async function confirm() {
    if (!user || !valid || busy) return;
    setBusy(true);
    setError('');
    try {
      const response = await apiFetch('/api/mobile/v1/auth/android/authorize', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        credentials: 'same-origin',
        redirect: 'error',
        cache: 'no-store',
        body: JSON.stringify({ provider, state, code_challenge: challenge, confirmation: user.id }),
      });
      const result = await response.json();
      if (result.error === 'different_provider') {
        setError(
          zh
            ? `请退出网页账号后使用 ${label} 登录。`
            : `Sign out of this browser and use ${label}.`,
        );
        return;
      }
      if (
        !response.ok ||
        typeof result.code !== 'string' ||
        !/^[A-Za-z0-9_.-]+$/.test(result.code)
      ) {
        setError(failure);
        return;
      }
      // The URI is fixed to our app. A browser may require another tap after the POST.
      const uri = `intent://signin/complete?state=${state}&code=${result.code}#Intent;scheme=${androidPackage}.auth;package=${androidPackage};end`;
      setIntent(uri);
      window.location.assign(uri);
    } catch (cause) {
      console.error('android.authorize', cause);
      setError(failure);
    } finally {
      setBusy(false);
    }
  }

  return (
    <main className="login-page">
      <section className="login-card">
        <h1 className="mb-6 text-2xl font-semibold tracking-tight">
          {zh ? '登录 LIF 安卓版' : 'Sign in to LIF for Android'}
        </h1>
        {!valid ? (
          <p role="alert">{failure}</p>
        ) : intent ? (
          <Button asChild className="h-12 w-full rounded-full">
            <a href={intent}>{zh ? '返回 LIF' : 'Return to LIF'}</a>
          </Button>
        ) : user ? (
          <>
            <p className="mb-3 break-all font-medium">{user.email}</p>
            <p className="mb-6 text-sm leading-6 text-muted-foreground">
              {zh
                ? '允许本机的 LIF 使用此账号和在线翻译。书库同步需要单独开启。仅在你刚从应用发起登录时继续。'
                : 'Allow LIF on this device to use your account and online translation. Library sync needs separate approval. Continue only if you started this sign-in from the app.'}
            </p>
            <Button
              className="h-12 w-full rounded-full"
              disabled={busy}
              onClick={() => void confirm()}
            >
              {zh ? '确认登录' : 'Confirm sign-in'}
            </Button>
            <Button
              variant="ghost"
              className="mt-3 h-12 w-full rounded-full"
              disabled={busy}
              onClick={() => {
                setBusy(true);
                void signOut({ redirectTo }).catch((cause) => {
                  console.error('android.switch', cause);
                  setError(failure);
                  setBusy(false);
                });
              }}
            >
              {zh ? '退出网页账号并切换账号' : 'Sign out of this browser and switch accounts'}
            </Button>
          </>
        ) : !error ? (
          <p role="status">{zh ? `正在前往 ${label}…` : `Opening ${label}…`}</p>
        ) : null}
        {error && (
          <p className="mt-5 text-sm text-destructive" role="alert">
            {error}
          </p>
        )}
      </section>
    </main>
  );
}
