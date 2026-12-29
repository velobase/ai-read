import 'server-only';
import { createHash } from 'node:crypto';
import NextAuth from 'next-auth';
import Google from 'next-auth/providers/google';
import Apple from 'next-auth/providers/apple';
import { appleConfigured, appleClientSecret, encryptAppleToken } from './apple-auth';
import { PrismaAdapter } from '@auth/prisma-adapter';
import type { Adapter } from 'next-auth/adapters';
import { cookies, headers } from 'next/headers';
import { database } from '@/prisma/database';
import {
  authEnabled,
  authConfigured,
  secureCookies,
  sessionCookieName,
  sessionCookieOptions,
  sessionSeconds,
} from './auth-config';
import { emailOwners, lockEmail, normalizeEmail, reviewSecretName } from './email-identity';
import { identifyRequest, logEvent, logException } from '@/logger';

export const hashSession = (token: string) => createHash('sha256').update(token).digest('hex');

export function androidSignupId(userId: string, provider: string, state: string) {
  return hashSession(JSON.stringify(['android-registration', userId, provider, state]));
}

// Android signs in through the web OAuth callback. Preserve Auth.js's verified
// new-user flag for the matching native exchange, never infer signup from account age.
async function noteAndroidSignup(userId: string, provider: string) {
  try {
    const target = (await cookies()).get('__Secure-ai-read.oauth.callbackUrl')?.value;
    if (!target || !process.env.APP_ORIGIN) return;
    const url = new URL(target, process.env.APP_ORIGIN);
    const state = url.searchParams.get('state');
    if (
      url.origin !== new URL(process.env.APP_ORIGIN).origin ||
      url.pathname !== '/android-login' ||
      url.searchParams.get('provider') !== provider ||
      !state ||
      !/^[A-Za-z0-9_-]{43}$/.test(state)
    )
      return;
    await database.$executeRaw`INSERT INTO "NativeAuthUse"(id, expires)
      SELECT ${androidSignupId(userId, provider, state)}, (now() AT TIME ZONE 'UTC') + interval '15 minutes'
      FROM appsflyer_settings WHERE platform='android' AND enabled AND encrypted_s2s_key IS NOT NULL
        AND 'af_complete_registration'=ANY(events)
      ON CONFLICT DO NOTHING`;
  } catch (error) {
    logException('appsflyer.android.registration', error, { userId });
  }
}

export function webDevice(agent: string) {
  const browser = /Edg\//.test(agent)
    ? 'Edge'
    : /Firefox\//.test(agent)
      ? 'Firefox'
      : /Chrome\//.test(agent)
        ? 'Chrome'
        : /Safari\//.test(agent)
          ? 'Safari'
          : '浏览器';
  const platform = /iPhone|iPad/.test(agent)
    ? 'iOS'
    : /Android/.test(agent)
      ? 'Android'
      : /Macintosh/.test(agent)
        ? 'Mac'
        : /Windows/.test(agent)
          ? 'Windows'
          : '其他设备';
  return `${browser} · ${platform}`;
}

const adapter: Adapter = {
  ...PrismaAdapter(database),
  async getUserByEmail(address) {
    const [owner] = await emailOwners(database, normalizeEmail(address));
    // Auth.js denies automatic OAuth linking if the address is already in use.
    return owner ? database.user.findUnique({ where: { id: owner.id } }) : null;
  },
  async createUser({ email: address, name, image, emailVerified }) {
    const email = normalizeEmail(address);
    return database.$transaction(async (tx) => {
      await lockEmail(tx, email);
      if (reviewSecretName(email) || (await emailOwners(tx, email)).length)
        throw new Error('account_link_required');
      return tx.user.create({ data: { email, name, image, emailVerified } });
    });
  },
  // Google tokens are discarded. Apple refresh tokens are encrypted solely for revocation.
  async linkAccount({ userId, provider, providerAccountId, type, refresh_token }) {
    if (provider === 'apple' && !refresh_token) throw new Error('apple_revocation_token_missing');
    await database.$transaction(async (tx) => {
      // A concurrent OAuth callback must not silently attach a provider to an
      // account which signed in in another tab. OAuth only creates its initial binding.
      await tx.$queryRaw`SELECT id FROM "User" WHERE id = ${userId} FOR UPDATE`;
      if (await tx.account.findFirst({ where: { userId }, select: { id: true } }))
        throw new Error('account_link_required');
      await tx.account.create({
        data: {
          userId,
          provider,
          providerAccountId,
          type,
          encryptedAppleRefreshToken:
            provider === 'apple'
              ? encryptAppleToken(refresh_token!, userId, providerAccountId)
              : null,
        },
      });
    });
  },
  async createSession(data) {
    const agent = (await headers()).get('user-agent') || '';
    const session = await database.session.create({
      data: {
        ...data,
        sessionToken: hashSession(data.sessionToken),
        device: webDevice(agent),
        kind: 'web',
      },
    });
    identifyRequest(session.userId, session.id);
    return { ...session, sessionToken: data.sessionToken };
  },
  async getSessionAndUser(token) {
    const record = await database.session.findUnique({
      where: { sessionToken: hashSession(token) },
      include: { user: true },
    });
    if (!record || record.kind !== 'web' || record.expires <= new Date()) return null;
    identifyRequest(record.userId, record.id);
    const { user, ...session } = record;
    return { user, session: { ...session, sessionToken: token } };
  },
  async updateSession({ sessionToken, expires }) {
    const record = await database.session.updateMany({
      where: { sessionToken: hashSession(sessionToken), kind: 'web' },
      data: { expires },
    });
    if (!record.count) return null;
    const session = await database.session.findUnique({
      where: { sessionToken: hashSession(sessionToken) },
    });
    return session ? { ...session, sessionToken } : null;
  },
  async deleteSession(token) {
    const sessionToken = hashSession(token);
    const record = await database.session.findFirst({
      where: { sessionToken, kind: 'web' },
      select: { id: true, userId: true, expires: true },
    });
    if (!record) return;
    if (record.expires > new Date()) identifyRequest(record.userId, record.id);
    await database.$transaction(async (tx) => {
      // Use the same account lock as mobile authorization/exchange. Deleting the
      // browser session also cascades every unexchanged grant issued by it.
      await tx.$queryRaw`SELECT "id" FROM "User" WHERE "id" = ${record.userId} FOR UPDATE`;
      await tx.session.deleteMany({ where: { sessionToken, userId: record.userId, kind: 'web' } });
    });
  },
};

const nextAuth = NextAuth(() => ({
  adapter,
  trustHost: true, // src/proxy.ts validates Host and strips forwarded host headers.
  secret: process.env.AUTH_SECRET,
  logger: {
    error(error) {
      logEvent('api.account', { outcome: 'error', error });
    },
  },
  useSecureCookies: secureCookies,
  cookies: {
    // Apple returns a cross-site form POST. Only OAuth correlation cookies need SameSite=None.
    ...(secureCookies
      ? Object.fromEntries(
          ['state', 'nonce', 'callbackUrl'].map((name) => [
            name,
            {
              name: `__Secure-ai-read.oauth.${name}`,
              options: {
                httpOnly: true,
                sameSite: 'none' as const,
                secure: true,
                path: '/',
                maxAge: 900,
              },
            },
          ]),
        )
      : {}),
    sessionToken: {
      name: sessionCookieName,
      options: sessionCookieOptions,
    },
  },
  providers: [
    ...(appleConfigured()
      ? [Apple({ clientId: process.env.AUTH_APPLE_ID, clientSecret: appleClientSecret() })]
      : []),
    ...(process.env.AUTH_GOOGLE_ID && process.env.AUTH_GOOGLE_SECRET
      ? [
          Google({
            clientId: process.env.AUTH_GOOGLE_ID,
            clientSecret: process.env.AUTH_GOOGLE_SECRET,
            authorization: { params: { scope: 'openid email profile', prompt: 'select_account' } },
            checks: ['pkce', 'state', 'nonce'],
          }),
        ]
      : []),
  ],
  session: { strategy: 'database', maxAge: sessionSeconds, updateAge: 24 * 60 * 60 },
  pages: { signIn: '/login', error: '/login' },
  events: {
    async signIn({ user, account, isNewUser }) {
      if (isNewUser && user.id && account?.provider)
        await noteAndroidSignup(user.id, account.provider);
      if (user.id && account?.provider === 'apple' && account.refresh_token) {
        await database.account.updateMany({
          where: {
            userId: user.id,
            provider: 'apple',
            providerAccountId: account.providerAccountId,
          },
          data: {
            encryptedAppleRefreshToken: encryptAppleToken(
              account.refresh_token,
              user.id,
              account.providerAccountId,
            ),
          },
        });
      }
    },
  },
  callbacks: {
    signIn({ account, profile }) {
      return (
        (account?.provider === 'google' && profile?.email_verified === true) ||
        (account?.provider === 'apple' && String(profile?.email_verified) === 'true')
      );
    },
    session({ session, user }) {
      session.user.id = user.id;
      return session;
    },
    redirect({ url, baseUrl }) {
      try {
        const target = new URL(url, baseUrl);
        return target.origin === baseUrl ? target.href : baseUrl;
      } catch {
        return baseUrl;
      }
    },
  },
}));

export const handlers = nextAuth.handlers;
export async function auth() {
  if (!authEnabled()) return null;
  if (!authConfigured()) throw new Error('Authentication is enabled but not fully configured.');
  return nextAuth.auth();
}
