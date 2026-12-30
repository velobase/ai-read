import 'server-only';
import { createHmac, randomBytes, randomInt, randomUUID, timingSafeEqual } from 'node:crypto';
import { isIP } from 'node:net';
import { z } from 'zod';
import { database } from '@/prisma/database';
import type { Prisma } from '@/prisma/generated/client';
import { hashSession, webDevice } from './auth';
import { sessionSeconds } from './auth-config';
import { emailOwners, lockEmail, normalizeEmail, reviewSecretName } from './email-identity';
import { sendEmailCode } from './email-message';
import { emailActionEnabled } from './email-settings';
import { registrationEvent } from './appsflyer-events';
import { mobileSessionDevice } from './mobile-auth';
import { logException } from '@/logger';

type Tx = Prisma.TransactionClient;
type Binding = { sessionId: string; userId: string };
export type EmailContext = {
  platform: 'web' | 'ios' | 'android';
  origin: string;
  binding?: Binding;
};

export class EmailAuthError extends Error {
  constructor(
    readonly code: string,
    readonly status = 400,
    readonly retryAfter?: number,
    options?: ErrorOptions,
  ) {
    super(code, options);
    this.name = 'EmailAuthError';
  }
}

const hour = 3600000;
const lifetime = 600000;
const cooldown = 60;
const maxAttempts = 5;
const reviewAttemptsPerHour = 10;
const address = z.email().max(254);

function digest(value: string) {
  return createHmac('sha256', process.env.AUTH_SECRET!).update(value).digest('hex');
}

function challengeDigest(id: string, code: string, review: boolean) {
  return digest(`${review ? 'review' : 'email'}-code:${id}:${code}`);
}

// Only an explicitly provisioned, single-identity review account can use a fixed code.
// The email lock serializes the failure budget across requests, devices and pods.
async function reviewCode(tx: Tx, email: string, userId: string | null) {
  const key = reviewSecretName(email);
  if (!key) return null;
  const [id, code, extra] = (process.env[key] ?? '').split(':');
  if (!z.uuidv4().safeParse(id).success || !/^\d{6}$/.test(code) || extra !== undefined)
    throw new EmailAuthError('auth_unavailable', 503);
  if (id !== userId) throw new EmailAuthError('account_changed', 409);
  const user = await tx.user.findFirst({
    where: { id, email, isAdmin: false, emailVerified: { not: null } },
    select: { accounts: { select: { type: true, provider: true, providerAccountId: true } } },
  });
  const account = user?.accounts[0];
  if (
    user?.accounts.length !== 1 ||
    account?.type !== 'store-review' ||
    account.provider !== 'email' ||
    account.providerAccountId !== email
  )
    throw new EmailAuthError('account_changed', 409);
  const failures = await tx.emailChallenge.aggregate({
    where: { email, createdAt: { gt: new Date(Date.now() - hour) } },
    _sum: { attempts: true },
  });
  if ((failures._sum.attempts ?? 0) >= reviewAttemptsPerHour)
    throw new EmailAuthError('too_many_attempts', 429);
  return code;
}

function ipKey(request: Request) {
  // Nginx sets X-Real-IP. With full forwarding the Cloudflare hop follows the client.
  const originIp = request.headers.get('x-real-ip')?.trim();
  const chain = request.headers.get('x-forwarded-for')?.split(',');
  const ip = [originIp, chain?.at(-2)?.trim(), chain?.at(-1)?.trim()].find(
    (value) => value && isIP(value),
  );
  return digest('email-ip:' + (ip ?? 'unknown'));
}

async function checkBinding(tx: Tx, identity: Binding, email: string, requested = new Date()) {
  if (reviewSecretName(email)) throw new EmailAuthError('invalid_email');
  const session = await tx.session.findFirst({
    where: { id: identity.sessionId, userId: identity.userId, expires: { gt: new Date() } },
    select: {
      createdAt: true,
      user: { select: { email: true, accounts: { select: { provider: true } } } },
    },
  });
  if (!session) throw new EmailAuthError('invalid_session', 401);
  const { accounts } = session.user;
  const current = normalizeEmail(session.user.email);
  const relay =
    current.endsWith('@privaterelay.appleid.com') && accounts.some((a) => a.provider === 'apple');
  if (current !== email && !relay) throw new EmailAuthError('invalid_email');
  // A code delivered to a different inbox only proves control of the new address.
  // Require a recent sign-in to the original Apple account before issuing it.
  if (current !== email && requested.getTime() - session.createdAt.getTime() > 15 * 60_000)
    throw new EmailAuthError('reauth_required', 403);
  if (accounts.some((a) => a.provider === 'email'))
    throw new EmailAuthError('account_changed', 409);
}

async function reserveSend(tx: Tx, email: string, ip: string, now: Date) {
  const createdAt = { gt: new Date(now.getTime() - hour) };
  const recent = reviewSecretName(email)
    ? []
    : await tx.emailChallenge.findMany({
        where: { email, createdAt },
        select: { createdAt: true },
        orderBy: { createdAt: 'desc' },
        take: 5,
      });
  const fromIp = await tx.emailChallenge.findMany({
    where: { ipKey: ip, createdAt },
    select: { createdAt: true },
    orderBy: { createdAt: 'desc' },
    skip: 29,
    take: 1,
  });
  const until = Math.max(
    recent[0] ? recent[0].createdAt.getTime() + cooldown * 1000 : 0,
    recent[4] ? recent[4].createdAt.getTime() + hour : 0,
    fromIp[0] ? fromIp[0].createdAt.getTime() + hour : 0,
  );
  if (until > now.getTime())
    throw new EmailAuthError('rate_limited', 429, Math.ceil((until - now.getTime()) / 1000));
  await tx.emailChallenge.deleteMany({ where: { createdAt: { lte: createdAt.gt } } });
}

export async function requestEmailCode(
  request: Request,
  body: Record<string, unknown>,
  ctx: EmailContext,
) {
  const parsed = address.safeParse(
    typeof body.email === 'string' ? normalizeEmail(body.email) : '',
  );
  if (!parsed.success) throw new EmailAuthError('invalid_email');
  const email = parsed.data;
  const ip = ipKey(request);
  const challengeId = randomUUID();
  const { binding, platform } = ctx;
  const deliveryCode = await database.$transaction(async (tx) => {
    if (!(await emailActionEnabled(tx, platform, !!binding)))
      throw new EmailAuthError('auth_unavailable', 403);
    // Serialize quota checks across pods. No network calls while either lock is held.
    await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended(${'email-ip:' + ip}, 0))`;
    await lockEmail(tx, email);
    if (binding) await checkBinding(tx, binding, email);
    const createdAt = new Date();
    await reserveSend(tx, email, ip, createdAt);
    const owners = await emailOwners(tx, email);
    const fixed = await reviewCode(tx, email, owners.length === 1 ? owners[0].id : null);
    const code = fixed ?? String(randomInt(1_000_000)).padStart(6, '0');
    // Reviewers may use the same store account concurrently on different devices.
    if (!fixed)
      await tx.emailChallenge.updateMany({
        where: { email, digest: { not: null } },
        data: { digest: null },
      });
    await tx.emailChallenge.create({
      data: {
        id: challengeId,
        email,
        ipKey: ip,
        platform,
        sessionId: binding?.sessionId,
        userId: binding?.userId ?? owners[0]?.id,
        createdAt,
        expiresAt: new Date(createdAt.getTime() + lifetime),
        digest: challengeDigest(challengeId, code, !!fixed),
      },
    });
    return fixed ? null : code;
  });
  if (!deliveryCode) return { challengeId, retryAfter: cooldown };
  try {
    await sendEmailCode(
      email,
      deliveryCode,
      challengeId,
      typeof body.locale === 'string' ? body.locale : 'en',
      !!binding,
    );
  } catch (error) {
    // A provider timeout can be ambiguous. Retire the code and retain the quota charge.
    try {
      await database.emailChallenge.updateMany({
        where: { id: challengeId },
        data: { digest: null },
      });
    } catch (cleanupError) {
      logException('email.challenge.retire', cleanupError, { challengeId });
    }
    throw new EmailAuthError('auth_unavailable', 503, cooldown, { cause: error });
  }
  return { challengeId, retryAfter: cooldown };
}

async function link(tx: Tx, userId: string, email: string) {
  await tx.account.create({
    data: { userId, provider: 'email', providerAccountId: email, type: 'email' },
  });
  // A relay customer's private sign-in address is never substituted into outreach or their profile.
  await tx.user.updateMany({
    where: { id: userId, emailVerified: null, email: { equals: email, mode: 'insensitive' } },
    data: { emailVerified: new Date() },
  });
}

async function openSession(tx: Tx, userId: string, ctx: EmailContext, request: Request) {
  const token = randomBytes(32).toString('base64url');
  const expires = new Date(Date.now() + sessionSeconds * 1000);
  const { platform } = ctx;
  const session = await tx.session.create({
    data: {
      sessionToken: hashSession(token),
      userId,
      expires,
      permissions: ['account_ai'],
      ...(platform === 'web'
        ? { kind: 'web', device: webDevice(request.headers.get('user-agent') ?? '') }
        : { kind: 'mobile', origin: ctx.origin, device: mobileSessionDevice[platform] }),
    },
    select: {
      id: true,
      permissions: true,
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
  return {
    token,
    expires,
    sessionId: session.id,
    user: session.user,
    permissions: session.permissions,
  };
}

export async function verifyEmailCode(
  request: Request,
  body: Record<string, unknown>,
  ctx: EmailContext,
) {
  const { challengeId, code } = body;
  if (
    typeof challengeId !== 'string' ||
    !z.uuidv4().safeParse(challengeId).success ||
    typeof code !== 'string' ||
    !/^\d{6}$/.test(code)
  )
    throw new EmailAuthError('invalid_code');
  const { binding, platform } = ctx;
  const result = await database.$transaction(async (tx) => {
    if (!(await emailActionEnabled(tx, platform, !!binding)))
      throw new EmailAuthError('auth_unavailable', 403);
    // Take the same email lock as a resend before reading the current digest or creating a user.
    const target = await tx.emailChallenge.findUnique({
      where: { id: challengeId },
      select: { email: true },
    });
    if (!target) throw new EmailAuthError('code_expired');
    const { email } = target;
    await lockEmail(tx, email);
    const row = await tx.emailChallenge.findUnique({ where: { id: challengeId } });
    if (
      !row?.digest ||
      row.expiresAt <= new Date() ||
      row.platform !== platform ||
      row.sessionId !== (binding?.sessionId ?? null) ||
      (binding && row.userId !== binding.userId)
    )
      throw new EmailAuthError('code_expired');
    if (row.userId) {
      // Account deletion locks the user first and then cascades to this challenge.
      const users = await tx.$queryRaw<
        { id: string }[]
      >`SELECT id FROM "User" WHERE id = ${row.userId} FOR UPDATE`;
      if (!users.length) throw new EmailAuthError('code_expired');
    }
    const fixed = await reviewCode(tx, email, row.userId);
    // Rotating a credential also invalidates its outstanding challenges.
    if (fixed && (binding || challengeDigest(row.id, fixed, true) !== row.digest))
      throw new EmailAuthError('code_expired');
    const expected = challengeDigest(row.id, code, !!fixed);
    if (!timingSafeEqual(Buffer.from(expected, 'hex'), Buffer.from(row.digest, 'hex'))) {
      const attempts = row.attempts + 1;
      const exhausted = attempts >= maxAttempts;
      await tx.emailChallenge.update({
        where: { id: row.id },
        data: { attempts, ...(exhausted ? { digest: null } : {}) },
      });
      // Return and commit the failed attempt before the handler reports it.
      return exhausted
        ? new EmailAuthError('too_many_attempts', 429)
        : new EmailAuthError('invalid_code');
    }
    await tx.emailChallenge.update({ where: { id: row.id }, data: { digest: null } });
    const owners = await emailOwners(tx, email);
    if (binding) {
      await checkBinding(tx, binding, email, row.createdAt);
      if (owners.some((owner) => owner.id !== binding.userId))
        return new EmailAuthError('email_taken', 409);
      await link(tx, binding.userId, email);
      return null;
    }
    // Only a verified, explicitly linked identity may open an existing user's session.
    if (owners.length > 1 || (owners[0]?.id ?? null) !== row.userId)
      return new EmailAuthError('account_changed', 409);
    let userId = row.userId;
    if (userId) {
      const linked = await tx.account.findUnique({
        where: { provider_providerAccountId: { provider: 'email', providerAccountId: email } },
      });
      if (linked?.userId !== userId) return new EmailAuthError('account_link_required', 409);
    } else {
      const user = await tx.user.create({
        data: { email, emailVerified: new Date(), name: 'Reader' },
      });
      userId = user.id;
      await link(tx, userId, email);
      await registrationEvent(tx, userId, platform, 'email');
    }
    return openSession(tx, userId, ctx, request);
  });
  if (result instanceof EmailAuthError) throw result;
  return result;
}
