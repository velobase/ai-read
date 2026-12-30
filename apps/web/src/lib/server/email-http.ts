import 'server-only';
import { cookies } from 'next/headers';
import { clientFields } from '@/api-client/request-metadata';
import { identifyRequest, logException, observedRoute } from '@/logger';
import { database } from '@/prisma/database';
import { accountBody } from './account-request';
import { hashSession } from './auth';
import {
  authConfigured,
  emailConfigured,
  nativeAuthConfigured,
  sessionCookieName,
  sessionCookieOptions,
} from './auth-config';
import { EmailAuthError, requestEmailCode, verifyEmailCode, type EmailContext } from './email-auth';
import { emailAccess } from './email-settings';
import { MobileAuthError, mobileAuthOrigin, requireMobileSession } from './mobile-auth';

const noStore = { 'Cache-Control': 'no-store' };

function failure(error: unknown) {
  logException('auth.email', error);
  const known = error instanceof EmailAuthError || error instanceof MobileAuthError;
  const retryAfter = error instanceof EmailAuthError ? error.retryAfter : undefined;
  return Response.json(
    { error: known ? error.code : 'auth_unavailable', retryAfter },
    {
      status: known ? error.status : 503,
      headers: retryAfter ? { ...noStore, 'Retry-After': String(retryAfter) } : noStore,
    },
  );
}

async function webBinding() {
  const token = (await cookies()).get(sessionCookieName)?.value;
  if (!token) throw new EmailAuthError('invalid_session', 401);
  const session = await database.session.findFirst({
    where: { sessionToken: hashSession(token), kind: 'web', expires: { gt: new Date() } },
    select: { id: true, userId: true },
  });
  if (!session) throw new EmailAuthError('invalid_session', 401);
  identifyRequest(session.userId, session.id);
  return { sessionId: session.id, userId: session.userId };
}

async function context(
  request: Request,
  mobile: boolean,
  bind: boolean,
  body: Record<string, unknown>,
): Promise<EmailContext> {
  if (!emailConfigured() || !(mobile ? nativeAuthConfigured() : authConfigured()))
    throw new EmailAuthError('auth_unavailable', 503);
  if (!mobile) {
    // The application proxy validates Host and same-origin POSTs on all Web routes.
    return {
      platform: 'web',
      origin: new URL(request.url).origin,
      binding: bind ? await webBinding() : undefined,
    };
  }
  const origin = mobileAuthOrigin(request);
  if (bind) {
    const { sessionId, user, platform } = await requireMobileSession(request);
    return { origin, platform, binding: { sessionId, userId: user.id } };
  }
  if (
    (body.platform !== 'ios' && body.platform !== 'android') ||
    request.headers.get(clientFields.platform[0]) !== body.platform
  )
    throw new EmailAuthError('invalid_request');
  return { origin, platform: body.platform };
}

type Route = `/api/${'mobile/v1/' | ''}${'account/email/bind' | 'auth/email'}/${'send' | 'verify'}`;

export function emailRoute(route: Route) {
  const mobile = route.startsWith('/api/mobile/');
  const bind = route.includes('/bind/');
  return observedRoute(
    'api.auth',
    async (request: Request) => {
      try {
        const body = await accountBody(request).catch((cause) => {
          throw new EmailAuthError('invalid_request', 400, undefined, { cause });
        });
        const ctx = await context(request, mobile, bind, body);
        if (route.endsWith('/send')) {
          return Response.json(await requestEmailCode(request, body, ctx), { headers: noStore });
        }
        const exchange = await verifyEmailCode(request, body, ctx);
        if (exchange) {
          identifyRequest(exchange.user.id, exchange.sessionId);
          if (mobile) return Response.json(exchange, { headers: noStore });
          (await cookies()).set(sessionCookieName, exchange.token, {
            ...sessionCookieOptions,
            expires: exchange.expires,
          });
        }
        return Response.json({ ok: true }, { headers: noStore });
      } catch (error) {
        return failure(error);
      }
    },
    route,
  );
}

export async function mobileEmailStatus(request: Request) {
  try {
    const platform = request.headers.get(clientFields.platform[0]);
    const { loginEnabled, bindingEnabled } = nativeAuthConfigured()
      ? await emailAccess(platform === 'android' || platform === 'ios' ? platform : null)
      : { loginEnabled: false, bindingEnabled: false };
    if (!request.headers.has('authorization'))
      return Response.json({ enabled: loginEnabled, email: null }, { headers: noStore });
    const session = await requireMobileSession(request);
    const account = await database.account.findFirst({
      where: { userId: session.user.id, provider: 'email' },
      select: { providerAccountId: true },
    });
    return Response.json(
      { enabled: bindingEnabled, email: account?.providerAccountId ?? null },
      { headers: noStore },
    );
  } catch (error) {
    return failure(error);
  }
}
