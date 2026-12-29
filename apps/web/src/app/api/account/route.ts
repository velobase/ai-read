import { observedRoute } from '@/logger';
import { deleteAccount, accountDeletionFailure } from '@/lib/server/account-deletion';
import { auth, hashSession } from '@/lib/server/auth';
import { database } from '@/prisma/database';
import { accountBody, unauthorized } from '@/lib/server/account-request';
import { sessionCookieName } from '@/lib/server/auth-config';
import { profileColors } from '@/lib/library-state';
import { cookies } from 'next/headers';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

async function handleGET() {
  const session = await auth();
  if (!session?.user?.id) return unauthorized();
  const token = (await cookies()).get(sessionCookieName)?.value;
  const [accounts, sessions] = await Promise.all([
    database.account.findMany({
      where: { userId: session.user.id },
      select: { provider: true, providerAccountId: true },
    }),
    database.session.findMany({
      where: { userId: session.user.id, expires: { gt: new Date() } },
      orderBy: { createdAt: 'desc' },
    }),
  ]);
  return Response.json({
    accounts: accounts.map(({ provider, providerAccountId }) =>
      provider === 'email' ? { provider, email: providerAccountId } : { provider },
    ),
    sessions: sessions.map(({ id, device, createdAt, expires, sessionToken }) => ({
      id,
      device,
      createdAt,
      expires,
      current: Boolean(token && hashSession(token) === sessionToken),
    })),
  });
}

async function handlePATCH(request: Request) {
  const session = await auth();
  if (!session?.user?.id) return unauthorized();
  let body: Record<string, unknown>;
  try {
    body = await accountBody(request);
  } catch {
    return Response.json({ error: '无法读取资料，请重试。' }, { status: 400 });
  }
  const { name, bio, color } = body;
  if (
    typeof name !== 'string' ||
    !name.trim() ||
    name.trim().length > 40 ||
    typeof bio !== 'string' ||
    bio.length > 120 ||
    typeof color !== 'string' ||
    !profileColors.includes(color)
  ) {
    return Response.json(
      { error: '请填写 1–40 字的昵称、120 字以内的简介，并选择头像颜色。' },
      { status: 400 },
    );
  }
  await database.user.update({
    where: { id: session.user.id },
    data: { name: name.trim(), bio: bio.trim(), color },
  });
  return Response.json({ ok: true });
}

async function handleDELETE(request: Request) {
  const session = await auth();
  const jar = await cookies();
  const token = jar.get(sessionCookieName)?.value;
  if (!session?.user?.id || !token) return unauthorized();
  let body;
  try {
    body = await accountBody(request);
  } catch {
    return Response.json({ error: 'invalid_request' }, { status: 400 });
  }
  if (body.confirmation !== session.user.id)
    return Response.json({ error: 'confirmation_required' }, { status: 400 });
  try {
    await deleteAccount({ userId: session.user.id, sessionToken: hashSession(token), kind: 'web' });
    jar.delete(sessionCookieName);
    return Response.json({ ok: true });
  } catch (error) {
    return accountDeletionFailure(error);
  }
}

export const GET = observedRoute('api.account', handleGET, '/api/account');
export const PATCH = observedRoute('api.account', handlePATCH, '/api/account');
export const DELETE = observedRoute('api.account', handleDELETE, '/api/account');
