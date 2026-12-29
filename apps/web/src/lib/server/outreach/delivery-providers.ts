import 'server-only';
import { createECDH, createHash } from 'node:crypto';
import { logException } from '@/logger';
import { GoogleAuth } from 'google-auth-library';
import { generateRequestDetails, type PushSubscription } from 'web-push';
import type { NotificationPayload, Platform } from '@/api-client/outreach';

export class ProviderError extends Error {
  constructor(
    readonly code: string,
    readonly retryable: boolean,
    readonly disableEndpoint = false,
    cause?: unknown,
    readonly retryAfterMs = 0,
  ) {
    super(code, { cause });
    this.name = 'ProviderError';
  }
}

export function digest(input: string) {
  return createHash('sha256').update(input).digest('hex');
}

export function validWebPushEndpoint(endpoint: string) {
  if (!URL.canParse(endpoint)) return false;
  const { protocol, port, username, password, hostname, pathname, hash } = new URL(endpoint);
  return (
    protocol === 'https:' &&
    !port &&
    !username &&
    !password &&
    !hash &&
    pathname !== '/' &&
    (hostname === 'fcm.googleapis.com' ||
      hostname === 'updates.push.services.mozilla.com' ||
      hostname.endsWith('.notify.windows.com') ||
      hostname.endsWith('.push.apple.com') ||
      hostname === 'push.apple.com')
  );
}

export function validateSubscription(subscription: unknown): subscription is PushSubscription {
  const s = subscription as Partial<PushSubscription> | null;
  if (
    !s ||
    typeof s.endpoint !== 'string' ||
    !validWebPushEndpoint(s.endpoint) ||
    typeof s.keys?.p256dh !== 'string' ||
    typeof s.keys.auth !== 'string' ||
    !/^[\w-]{87}=?$/.test(s.keys.p256dh) ||
    !/^[\w-]{22}(?:==)?$/.test(s.keys.auth)
  )
    return false;
  const key = Buffer.from(s.keys.p256dh, 'base64url');
  if (key.length !== 65 || key[0] !== 4) return false;
  // Invalid curve points are rejected here, before the subscription becomes eligible.
  try {
    const ecdh = createECDH('prime256v1');
    ecdh.generateKeys();
    ecdh.computeSecret(key);
    return true;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ERR_CRYPTO_ECDH_INVALID_PUBLIC_KEY') {
      logException('outreach.web_push.invalid_subscription', error);
      return false;
    }
    throw error;
  }
}

export type Endpoint = {
  installation_id: string;
  platform: Platform;
  token: string | null;
  native_token: string | null;
  subscription: unknown;
  locale: string;
};

type Message = {
  userId: string;
  campaignId: string;
  payload: NotificationPayload;
  preview: boolean;
  locale: string;
};
export function pushProvider(endpoint: Endpoint) {
  if (endpoint.platform === 'web') return 'web';
  return endpoint.platform === 'android' &&
    endpoint.native_token &&
    (process.env.FCM_PROJECT_ID || process.env.FCM_SERVICE_ACCOUNT_JSON || !endpoint.token)
    ? 'fcm'
    : 'expo';
}

function localized(locale: string) {
  const language = locale.toLowerCase().split(/[-_]/)[0];
  switch (language) {
    case 'zh':
      if (/tw|hant|hk/i.test(locale))
        return { preview: '你有一則新訊息', open: '開啟 LeafRead', unsubscribe: '取消訂閱郵件通知' };
      return { preview: '你有一条新消息', open: '打开 LeafRead', unsubscribe: '退订邮件通知' };
    case 'de':
      return {
        preview: 'Du hast eine neue Benachrichtigung',
        open: 'LeafRead öffnen',
        unsubscribe: 'E-Mail-Benachrichtigungen abbestellen',
      };
    case 'ar':
      return {
        preview: 'لديك إشعار جديد',
        open: 'فتح LeafRead',
        unsubscribe: 'إلغاء الاشتراك في إشعارات البريد الإلكتروني',
      };
    case 'pt':
      return {
        preview: 'Você tem uma nova notificação',
        open: 'Abrir LeafRead',
        unsubscribe: 'Cancelar notificações por e-mail',
      };
    case 'ja':
      return {
        preview: '新しいお知らせがあります',
        open: 'LeafRead を開く',
        unsubscribe: '配信停止',
      };
    case 'ko':
      return {
        preview: '새 알림이 있습니다',
        open: 'LeafRead 열기',
        unsubscribe: '알림 이메일 구독 취소',
      };
    case 'es':
      return {
        preview: 'Tienes una notificación nueva',
        open: 'Abrir LeafRead',
        unsubscribe: 'Cancelar suscripción',
      };
    case 'fr':
      return {
        preview: 'Vous avez une nouvelle notification',
        open: 'Ouvrir LeafRead',
        unsubscribe: 'Se désabonner',
      };
    default:
      return {
        preview: 'You have a new notification',
        open: 'Open LeafRead',
        unsubscribe: 'Unsubscribe from email notifications',
      };
  }
}

function notification({ userId, campaignId, payload, preview, locale }: Message) {
  const { deliveryId, target, targetId, category } = payload;
  return {
    title: preview ? payload.title : 'LeafRead',
    body: preview ? payload.body : localized(locale).preview,
    data: { schema: 1, userId, deliveryId, campaignId, target, targetId, category },
  };
}

const expoBase = 'https://exp.host/--/api/v2/push/';
type ExpoResult = { status: 'ok' | 'error'; id?: string; details?: { error?: string } };
type GatewayResponse = {
  data?: ExpoResult | ExpoResult[] | Record<string, ExpoResult>;
  errors?: { code?: string }[];
  error?: { details?: { errorCode?: string }[] };
  id?: string;
  name?: string;
};

async function post(url: string, headers: Record<string, string>, body: BodyInit, web = false) {
  const response = await fetch(url, {
    method: 'POST',
    headers,
    body,
    redirect: 'manual',
    cache: 'no-store',
    signal: AbortSignal.timeout(15_000),
  });
  const raw = await response.text();
  const metadata = {
    status: response.status,
    headers: Object.fromEntries(response.headers),
    body: raw,
  };
  if (web && response.ok) return {} as GatewayResponse;
  let json: GatewayResponse = {};
  let parseError: unknown;
  try {
    json = JSON.parse(raw);
    if (!json || typeof json !== 'object') throw new TypeError('Expected a JSON object');
  } catch (error) {
    parseError = error;
  }
  if (!response.ok || parseError) {
    const code =
      json?.error?.details?.find?.((detail) => detail.errorCode)?.errorCode ||
      json?.errors?.[0]?.code ||
      (response.ok ? 'invalid_response' : `http_${response.status}`);
    const retry = response.headers.get('retry-after');
    const after = retry
      ? Number.isFinite(+retry)
        ? +retry * 1000
        : Date.parse(retry) - Date.now()
      : 0;
    throw new ProviderError(
      code,
      response.ok || [408, 409, 425, 429].includes(response.status) || response.status >= 500,
      code === 'UNREGISTERED' || (web && [404, 410].includes(response.status)),
      { ...metadata, parseError },
      Number.isFinite(after) ? after : 0,
    );
  }
  return json;
}

function expoRequest(method: 'send' | 'getReceipts', data: unknown) {
  const headers: Record<string, string> = { 'Content-Type': 'application/json' };
  if (process.env.EXPO_PUSH_ACCESS_TOKEN)
    headers.Authorization = `Bearer ${process.env.EXPO_PUSH_ACCESS_TOKEN}`;
  return post(expoBase + method, headers, JSON.stringify(data));
}

export function expoError(result: ExpoResult) {
  const code = result.details?.error || 'invalid_expo_result';
  return new ProviderError(
    code,
    ![
      'DeviceNotRegistered',
      'MessageTooBig',
      'MismatchSenderId',
      'InvalidCredentials',
      'InvalidProviderToken',
    ].includes(code),
    code === 'DeviceNotRegistered',
    result,
  );
}

export async function receipts(ids: string[]) {
  const response = await expoRequest('getReceipts', { ids });
  if (!response.data || Array.isArray(response.data) || 'status' in response.data) {
    throw new ProviderError('invalid_expo_receipts', true, false, response);
  }
  return response.data;
}

let fcm: { auth: GoogleAuth; project: string } | undefined;
function firebase() {
  if (fcm) return fcm;
  const credentials = process.env.FCM_SERVICE_ACCOUNT_JSON
    ? JSON.parse(process.env.FCM_SERVICE_ACCOUNT_JSON)
    : undefined;
  const project = process.env.FCM_PROJECT_ID || credentials?.project_id;
  if (!project) throw new ProviderError('fcm_not_configured', false);
  fcm = {
    auth: new GoogleAuth({
      credentials,
      scopes: ['https://www.googleapis.com/auth/firebase.messaging'],
    }),
    project,
  };
  return fcm;
}

async function firebaseToken(auth: GoogleAuth) {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    const access = await Promise.race([
      auth.getAccessToken(),
      new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(new ProviderError('fcm_auth_timeout', true)), 15_000);
      }),
    ]);
    if (!access) throw new ProviderError('missing_fcm_credentials', false);
    return access;
  } finally {
    clearTimeout(timer);
  }
}

export async function sendPush(endpoint: Endpoint, message: Message) {
  const { title, body, data } = notification(message);
  const key = digest(data.deliveryId);
  switch (pushProvider(endpoint)) {
    case 'web': {
      const {
        WEB_PUSH_SUBJECT: subject,
        WEB_PUSH_PRIVATE_KEY: privateKey,
        WEB_PUSH_PUBLIC_KEY: publicKey,
      } = process.env;
      if (!subject || !privateKey || !publicKey)
        throw new ProviderError('web_push_not_configured', false);
      const subscription = endpoint.subscription;
      if (
        !validateSubscription(subscription) ||
        (subscription.expirationTime && subscription.expirationTime < Date.now())
      ) {
        throw new ProviderError('invalid_web_subscription', false, true);
      }
      const request = generateRequestDetails(subscription, JSON.stringify({ title, body, data }), {
        TTL: 86400,
        topic: key.slice(0, 32),
        vapidDetails: { subject, privateKey, publicKey },
      });
      await post(subscription.endpoint, request.headers, new Uint8Array(request.body), true);
      return null;
    }
    case 'fcm': {
      const { auth, project } = firebase();
      const access = await firebaseToken(auth);
      // Expo Notifications reads data.body as a JSON string, including on a cold start.
      const response = await post(
        `https://fcm.googleapis.com/v1/projects/${encodeURIComponent(project)}/messages:send`,
        {
          Authorization: `Bearer ${access}`,
          'Content-Type': 'application/json',
        },
        JSON.stringify({
          message: {
            token: endpoint.native_token,
            notification: { title, body },
            data: { title, message: body, body: JSON.stringify(data), channelId: data.category },
            android: {
              ttl: '86400s',
              priority: 'HIGH',
              collapse_key: key,
              notification: { channel_id: data.category, tag: key, sound: 'default' },
            },
          },
        }),
      );
      if (!response.name) throw new ProviderError('invalid_fcm_response', true, false, response);
      return response.name;
    }
    case 'expo': {
      if (!endpoint.token || !/^(?:Exponent|Expo)PushToken\[[\w-]+\]$/.test(endpoint.token)) {
        throw new ProviderError('invalid_expo_token', false, true);
      }
      const response = await expoRequest('send', [
        {
          to: endpoint.token,
          title,
          body,
          data,
          sound: 'default',
          ttl: 86400,
          collapseId: key,
          ...(endpoint.platform === 'ios'
            ? { threadId: data.category }
            : { tag: key, channelId: data.category }),
        },
      ]);
      const ticket = Array.isArray(response.data) ? response.data[0] : undefined;
      if (!ticket) throw new ProviderError('invalid_expo_ticket', true, false, response);
      if (ticket.status !== 'ok' || !ticket.id) throw expoError(ticket);
      return ticket.id;
    }
  }
}

function escape(value: string) {
  return value
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&#39;');
}

export async function sendEmail(message: Message, email: string, token: string) {
  const { RESEND_API_KEY: key, OUTREACH_EMAIL_FROM: from, APP_ORIGIN: origin } = process.env;
  if (!key || !from || !origin || !token) throw new ProviderError('resend_not_configured', false);
  const { payload, locale, campaignId } = message;
  const link = new URL('/me/notifications', origin);
  if (link.protocol !== 'https:' || link.username || link.password)
    throw new ProviderError('invalid_app_origin', false);
  link.searchParams.set('deliveryId', payload.deliveryId);
  link.searchParams.set('utm_campaign', campaignId);
  const unsubscribe = new URL('/api/outreach/unsubscribe', origin);
  unsubscribe.searchParams.set('token', token);
  const subject = (payload.emailSubject || payload.title).replace(/[\r\n]+/g, ' ');
  const content = payload.emailBody || payload.body;
  const label = payload.ctaLabel || localized(locale).open;
  const optOut = localized(locale).unsubscribe;
  const response = await post(
    'https://api.resend.com/emails',
    {
      Authorization: `Bearer ${key}`,
      'Content-Type': 'application/json',
      'Idempotency-Key': `bypage-outreach/${payload.deliveryId}`,
    },
    JSON.stringify({
      from,
      to: [email],
      subject,
      tags: [{ name: 'bypage_delivery', value: payload.deliveryId }],
      headers: {
        'List-Unsubscribe': `<${unsubscribe.href}>`,
        'List-Unsubscribe-Post': 'List-Unsubscribe=One-Click',
      },
      html: `<h2>${escape(subject)}</h2><p>${escape(content).replace(/\r?\n/g, '<br>')}</p>
      <p><a href="${escape(link.href)}">${escape(label)}</a></p>
      <p><a href="${escape(unsubscribe.href)}">${escape(optOut)}</a></p>`,
      text: `${content}\n\n${label} ${link.href}\n\n${optOut} ${unsubscribe.href}`,
    }),
  );
  if (!response.id) throw new ProviderError('invalid_resend_response', true, false, response);
  return response.id;
}
