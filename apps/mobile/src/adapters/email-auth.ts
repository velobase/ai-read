import { accountSnapshot, requestScope } from './account';
import { platform } from './billing-identity';
import { serviceFetch } from './service-fetch';
import { apiOrigin } from './server-origin';
import type { Locale } from '../i18n';

export type EmailAccess = { enabled: boolean; email: string | null };

async function request(
  sessionId: string | undefined,
  path: string,
  signal: AbortSignal,
  body?: Record<string, string>,
) {
  const account = accountSnapshot();
  if (account.busy || account.loading || account.session?.sessionId !== sessionId)
    throw new Error('account_changed');
  const scope = requestScope(apiOrigin, signal, 35000);
  try {
    const authorization = await scope.headers();
    if (sessionId && !authorization.Authorization) throw new Error('account_changed');
    const response = await serviceFetch(scope.origin + '/api/mobile/v1/' + path, {
      method: body ? 'POST' : 'GET',
      headers: { ...authorization, Origin: scope.origin, 'Content-Type': 'application/json' },
      body: body && JSON.stringify(body),
      signal: scope.signal,
    });
    await scope.checkStatus(response.status);
    const data: Record<string, unknown> = await response.json();
    scope.assertCurrent();
    if (!response.ok) {
      throw Object.assign(
        new Error(typeof data.error === 'string' ? data.error : 'auth_unavailable'),
        {
          retryAfter: data.retryAfter,
        },
      );
    }
    return data;
  } finally {
    scope.close();
  }
}

export async function emailAccess(
  sessionId: string | undefined,
  signal: AbortSignal,
): Promise<EmailAccess> {
  const result = await request(sessionId, 'account/email', signal);
  if (
    typeof result.enabled !== 'boolean' ||
    (result.email !== null && typeof result.email !== 'string')
  ) {
    throw new Error('invalid_auth_response');
  }
  return { enabled: result.enabled, email: result.email };
}

export async function sendEmailCode(
  sessionId: string | undefined,
  email: string,
  locale: Locale,
  signal: AbortSignal,
) {
  const result = sessionId
    ? await request(sessionId, 'account/email/bind/send', signal, { email, locale })
    : await request(undefined, 'auth/email/send', signal, { email, locale, platform });
  if (
    typeof result.challengeId !== 'string' ||
    !result.challengeId ||
    typeof result.retryAfter !== 'number' ||
    !Number.isFinite(result.retryAfter)
  )
    throw new Error('invalid_auth_response');
  return { challengeId: result.challengeId, retryAfter: result.retryAfter };
}

export async function linkEmail(
  sessionId: string,
  challengeId: string,
  code: string,
  signal: AbortSignal,
) {
  const result = await request(sessionId, 'account/email/bind/verify', signal, {
    challengeId,
    code,
  });
  if (result.ok !== true) throw new Error('invalid_auth_response');
}
