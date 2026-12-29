import { useEffect, useRef, useState, type ReactNode } from 'react';
import { Platform, Pressable, Text, TextInput, View } from 'react-native';
import {
  accountAvailable,
  signInEmailAccount,
  useAccount,
  type AccountSession,
} from '../adapters/account';
import { emailAccess, linkEmail, sendEmailCode, type EmailAccess } from '../adapters/email-auth';
import { useApp } from '../context';
import type { TextKey } from '../i18n';
import { useLibraryController } from '../library-controller';
import { Button, styles } from './ui';

function TextAction({
  title,
  disabled,
  onPress,
}: {
  title: string;
  disabled: boolean;
  onPress: () => void;
}) {
  const { colors } = useApp();
  return (
    <Pressable
      accessible
      accessibilityRole="button"
      accessibilityState={{ disabled }}
      disabled={disabled}
      onPress={onPress}
      style={({ pressed }) => ({
        minHeight: 44,
        paddingHorizontal: 10,
        alignSelf: 'center',
        justifyContent: 'center',
        opacity: disabled || pressed ? 0.55 : 1,
      })}
    >
      <Text style={{ color: colors.muted, fontSize: 13 }}>{title}</Text>
    </Pressable>
  );
}

/** Keep the original providers immediately usable while email availability is loading. */
export function EmailAuth({
  session,
  children,
}: {
  session?: AccountSession;
  children?: ReactNode;
}) {
  const { t, colors, notify } = useApp();
  const { loading, busy, verified } = useAccount();
  const { blocked } = useLibraryController();
  const [access, setAccess] = useState<EmailAccess>();
  const [open, setOpen] = useState(false);
  const [linkRequired, setLinkRequired] = useState(false);
  const sessionId = session?.sessionId;

  useEffect(() => {
    if (!accountAvailable() || loading || busy || access) return;
    const pending = new AbortController();
    void emailAccess(sessionId, pending.signal)
      .then((value) => {
        if (!pending.signal.aborted) setAccess(value);
      })
      .catch((error) => {
        if (!pending.signal.aborted) console.error('account.email.availability', error);
      });
    return () => pending.abort();
  }, [access, sessionId, loading, busy, verified]);

  if (session && access?.email)
    return (
      <View style={{ gap: 5 }}>
        <Text style={{ color: colors.muted, fontSize: 13 }}>{t('emailLinked')}</Text>
        <Text style={{ color: colors.ink, fontSize: 15 }}>{access.email}</Text>
      </View>
    );
  if (open)
    return (
      <EmailForm
        session={session}
        disabled={loading || busy || blocked}
        close={() => {
          setOpen(false);
          setAccess(undefined);
        }}
        requireLink={() => {
          setOpen(false);
          setLinkRequired(true);
        }}
        linked={(email) => {
          setAccess({ enabled: true, email });
          setOpen(false);
          notify(t('emailLinkDone'));
        }}
      />
    );
  return (
    <>
      {children}
      {linkRequired && (
        <Text accessibilityRole="alert" style={{ color: colors.error, lineHeight: 21 }}>
          {t('emailLinkRequired')}
        </Text>
      )}
      {access?.enabled && (
        <TextAction
          title={t(session ? 'emailLink' : 'emailSignIn')}
          disabled={loading || busy || blocked}
          onPress={() => {
            setLinkRequired(false);
            setOpen(true);
          }}
        />
      )}
    </>
  );
}

const messages: Record<string, TextKey> = {
  reauth_required: 'emailReauth',
  invalid_email: 'emailInvalid',
  invalid_code: 'emailCodeInvalid',
  code_expired: 'emailCodeExpired',
  too_many_attempts: 'emailCodeExhausted',
  account_changed: 'emailAccountChanged',
  email_taken: 'emailTaken',
  rate_limited: 'emailRateLimited',
};

function EmailForm({
  session,
  disabled,
  close,
  requireLink,
  linked,
}: {
  session?: AccountSession;
  disabled: boolean;
  close: () => void;
  requireLink: () => void;
  linked: (email: string) => void;
}) {
  const { preferences, colors, t, notify } = useApp();
  const fixedEmail =
    session && !/@privaterelay\.appleid\.com$/i.test(session.user.email)
      ? session.user.email
      : undefined;
  const [email, setEmail] = useState(fixedEmail ?? '');
  const [challengeId, setChallengeId] = useState('');
  const [code, setCode] = useState('');
  const [pending, setPending] = useState<'send' | 'verify'>();
  const [error, setError] = useState<TextKey>();
  const [retry, setRetry] = useState<{ email: string; at: number }>();
  const [now, setNow] = useState(Date.now);
  const request = useRef<AbortController | null>(null);
  const address = email.trim().toLowerCase();
  const remaining = retry?.email === address ? Math.max(0, Math.ceil((retry.at - now) / 1000)) : 0;
  const waiting = remaining > 0;
  const locked = disabled || !!pending;
  const expired = error === 'emailCodeExpired' || error === 'emailCodeExhausted';
  const inputStyle = [
    styles.input,
    { backgroundColor: colors.surface, color: colors.ink, borderColor: colors.border },
  ];
  const hintStyle = { color: colors.muted, fontSize: 14, lineHeight: 21 };
  useEffect(() => () => request.current?.abort(), []);
  useEffect(() => {
    if (!waiting) return;
    const timer = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(timer);
  }, [waiting]);

  function cooldown(seconds: number) {
    const time = Date.now();
    setNow(time);
    setRetry({ email: address, at: time + seconds * 1000 });
  }

  async function submit(digits?: string) {
    if (request.current || locked || (!digits && waiting)) return;
    if (!digits && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(address)) {
      setError('emailInvalid');
      return;
    }
    const controller = new AbortController();
    request.current = controller;
    setPending(digits ? 'verify' : 'send');
    setError(undefined);
    try {
      if (!digits) {
        const result = await sendEmailCode(
          session?.sessionId,
          address,
          preferences.locale,
          controller.signal,
        );
        if (controller.signal.aborted) return;
        setEmail(address);
        setCode('');
        setChallengeId(result.challengeId);
        cooldown(result.retryAfter);
      } else if (session) {
        await linkEmail(session.sessionId, challengeId, digits, controller.signal);
        if (!controller.signal.aborted) linked(address);
      } else {
        await signInEmailAccount(challengeId, digits);
        if (!controller.signal.aborted) notify(t('accountSignedIn'));
      }
    } catch (cause) {
      if (controller.signal.aborted) return;
      const failure = cause as { code?: string; message?: string; retryAfter?: number };
      const name = failure?.code ?? failure?.message ?? '';
      if (name === 'account_link_required') {
        requireLink();
        return;
      }
      // A switch may change while the form is open. Refresh the available methods on close.
      if (name === 'auth_unavailable' && !failure.retryAfter) {
        close();
        notify(t('emailUnavailable'));
        return;
      }
      if (failure?.retryAfter && Number.isFinite(failure.retryAfter)) cooldown(failure.retryAfter);
      if (digits) setCode('');
      setError(messages[name] ?? 'emailUnavailable');
    } finally {
      request.current = null;
      if (!controller.signal.aborted) setPending(undefined);
    }
  }

  const sendTitle = waiting
    ? t('emailRetryIn', { n: remaining })
    : t(challengeId ? 'emailResend' : 'emailSend');
  return (
    <View style={{ gap: 12 }}>
      {challengeId ? (
        <>
          <Text style={hintStyle}>{t('emailCodeSent', { email: address })}</Text>
          <TextInput
            key={challengeId}
            autoFocus
            accessibilityLabel={t('emailCode')}
            autoComplete={Platform.OS === 'android' ? 'email-otp' : 'one-time-code'}
            textContentType="oneTimeCode"
            secureTextEntry
            keyboardType="number-pad"
            value={code}
            editable={!locked && !expired}
            placeholder={t('emailCode')}
            placeholderTextColor={colors.muted}
            style={[
              ...inputStyle,
              { textAlign: 'center', letterSpacing: code ? 7 : 0, fontSize: code ? 22 : 15 },
            ]}
            onChangeText={(text) => {
              if (locked || expired || request.current) return;
              const digits = text
                .normalize('NFKC')
                .replace(/[٠-٩۰-۹]/g, (d) => String(d.charCodeAt(0) % 16))
                .replace(/\D/g, '')
                .slice(0, 6);
              if (error === 'emailCodeInvalid') setError(undefined);
              setCode(digits);
              if (digits.length === 6) void submit(digits);
            }}
          />
        </>
      ) : (
        <>
          {fixedEmail ? (
            <Text style={{ color: colors.ink, fontSize: 16 }}>{fixedEmail}</Text>
          ) : (
            <TextInput
              autoFocus
              accessibilityLabel={t('emailAddress')}
              autoComplete="email"
              textContentType="emailAddress"
              keyboardType="email-address"
              autoCapitalize="none"
              autoCorrect={false}
              editable={!locked}
              value={email}
              placeholder={t('emailAddress')}
              placeholderTextColor={colors.muted}
              style={inputStyle}
              returnKeyType="send"
              onChangeText={(value) => {
                setEmail(value);
                setError(undefined);
              }}
              onSubmitEditing={() => void submit()}
            />
          )}
          <Text style={hintStyle}>
            {t(!session ? 'emailCreateHint' : fixedEmail ? 'emailLinkHint' : 'emailRelayHint')}
          </Text>
        </>
      )}
      {error && (
        <Text accessibilityRole="alert" style={{ color: colors.error, lineHeight: 21 }}>
          {t(error)}
        </Text>
      )}
      <Button
        secondary={!!challengeId}
        disabled={locked || waiting || !address}
        busy={!!pending}
        onPress={() => void submit()}
      >
        {pending === 'verify' ? t('emailVerifying') : sendTitle}
      </Button>
      <View style={{ flexDirection: 'row', justifyContent: 'center', flexWrap: 'wrap' }}>
        {challengeId && !fixedEmail && (
          <TextAction
            title={t('emailChange')}
            disabled={locked}
            onPress={() => {
              setChallengeId('');
              setCode('');
              setError(undefined);
            }}
          />
        )}
        <TextAction
          title={t(session ? 'cancel' : 'emailOtherMethods')}
          disabled={locked}
          onPress={close}
        />
      </View>
    </View>
  );
}
