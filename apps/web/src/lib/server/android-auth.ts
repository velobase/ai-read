import 'server-only';
import { identifyRequest } from '@/logger';
import { createHash, createHmac, randomBytes } from 'node:crypto';
import { EncryptJWT, jwtDecrypt } from 'jose';
import { cookies } from 'next/headers';
import { database } from '@/prisma/database';
import { androidSignupId, auth, hashSession } from './auth';
import { registrationEvent } from './appsflyer-events';
import { authProviders, nativeAuthConfigured, sessionCookieName } from './auth-config';
import { MobileAuthError, mobileSessionDevice, mobileAuthOrigin } from './mobile-auth';

const audience = 'leafread-android-authorization-v1';
const opaque = /^[A-Za-z0-9_-]{43}$/;
const month = 30 * 24 * 60 * 60 * 1000;

function grantKey() {
  if (!nativeAuthConfigured()) throw new MobileAuthError('auth_unavailable', 503);
  return createHmac('sha256', process.env.AUTH_SECRET!).update(audience).digest();
}

function providerName(provider: unknown) {
  if (provider !== 'apple' && provider !== 'google')
    throw new MobileAuthError('invalid_request', 400);
  if (!authProviders().includes(provider)) throw new MobileAuthError('auth_unavailable', 503);
  return provider;
}

function secret(value: unknown) {
  if (typeof value !== 'string' || !opaque.test(value))
    throw new MobileAuthError('invalid_request', 400);
  return value;
}

// The browser grants access only to the identity displayed at confirmation.
// Keep even the web session identifier out of the cleartext Android intent.
export async function authorizeAndroid(request: Request, body: Record<string, unknown>) {
  const origin = mobileAuthOrigin(request);
  const provider = providerName(body.provider);
  const state = secret(body.state);
  const challenge = secret(body.code_challenge);
  const session = await auth();
  const cookie = (await cookies()).get(sessionCookieName)?.value;
  const userId = session?.user?.id;
  if (!userId || !cookie) throw new MobileAuthError('invalid_session');
  if (body.confirmation !== userId) throw new MobileAuthError('account_changed', 409);
  const web = await database.session.findFirst({
    where: { userId, sessionToken: hashSession(cookie), kind: 'web', expires: { gt: new Date() } },
    select: { id: true, user: { select: { accounts: { select: { provider: true } } } } },
  });
  if (!web) throw new MobileAuthError('invalid_session');
  if (!web.user.accounts.some((account) => account.provider === provider))
    throw new MobileAuthError('different_provider', 409);

  const code = await new EncryptJWT({ provider, state, challenge, web: web.id })
    .setProtectedHeader({ alg: 'dir', enc: 'A256GCM' })
    .setAudience(audience)
    .setIssuer(origin)
    .setSubject(userId)
    .setJti(randomBytes(32).toString('base64url'))
    .setIssuedAt()
    .setExpirationTime('2m')
    .encrypt(grantKey());
  return { code };
}

export async function exchangeAndroid(request: Request, body: Record<string, unknown>) {
  const origin = mobileAuthOrigin(request);
  const provider = providerName(body.provider);
  const state = secret(body.state);
  const verifier = secret(body.code_verifier);
  if (typeof body.code !== 'string' || !body.code || body.code.length > 2048)
    throw new MobileAuthError('invalid_request', 400);
  const key = grantKey();
  const { payload } = await jwtDecrypt(body.code, key, {
    issuer: origin,
    audience,
    keyManagementAlgorithms: ['dir'],
    contentEncryptionAlgorithms: ['A256GCM'],
    requiredClaims: ['jti', 'iat', 'exp', 'sub'],
    maxTokenAge: '2m',
  }).catch((cause) => {
    throw new MobileAuthError('invalid_grant', 401, { cause });
  });
  const userId = payload.sub;
  const webId = payload.web;
  if (
    !userId ||
    typeof webId !== 'string' ||
    payload.state !== state ||
    payload.provider !== provider ||
    payload.challenge !== createHash('sha256').update(verifier).digest('base64url')
  )
    throw new MobileAuthError('invalid_grant');

  const token = randomBytes(32).toString('base64url');
  const session = await database.$transaction(async (tx) => {
    // Serialize with Web sign-out, account deletion and revocation of other devices.
    await tx.$queryRaw`SELECT "id" FROM "User" WHERE "id" = ${userId} FOR UPDATE`;
    const now = new Date();
    const grantExpires = new Date(payload.exp! * 1000);
    if (now >= grantExpires) throw new MobileAuthError('invalid_grant');
    const web = await tx.session.findFirst({
      where: {
        id: webId,
        userId,
        kind: 'web',
        expires: { gt: now },
        user: { accounts: { some: { provider } } },
      },
      select: { id: true },
    });
    if (!web) throw new MobileAuthError('invalid_grant');
    await tx.nativeAuthUse.deleteMany({ where: { expires: { lte: now } } });
    // Consume once, atomically with creation, even if two instances exchange concurrently.
    const used = await tx.nativeAuthUse.createMany({
      data: [{ id: hashSession(audience + ':' + payload.jti), expires: grantExpires }],
      skipDuplicates: true,
    });
    if (!used.count) throw new MobileAuthError('invalid_grant');
    await registrationEvent(
      tx,
      userId,
      'android',
      provider,
      androidSignupId(userId, provider, state),
    );
    return tx.session.create({
      data: {
        userId,
        origin,
        sessionToken: hashSession(token),
        expires: new Date(now.getTime() + month),
        kind: 'mobile',
        permissions: ['account_ai'],
        device: mobileSessionDevice.android,
      },
      include: {
        user: {
          select: {
            id: true,
            name: true,
            email: true,
            image: true,
            bio: true,
            color: true,
            createdAt: true,
          },
        },
      },
    });
  });
  identifyRequest(session.userId, session.id);
  return {
    token,
    sessionId: session.id,
    expires: session.expires.toISOString(),
    user: session.user,
    permissions: session.permissions,
  };
}
