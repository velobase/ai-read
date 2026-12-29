import 'server-only';
import { logException } from '@/logger';
import { database } from '@/prisma/database';
import { nativeAppleClientId, revokeAppleToken } from './apple-auth';

export class AccountDeletionError extends Error {
  constructor(
    public status: number,
    code: string,
  ) {
    super(code);
  }
}
export async function deleteAccount(identity: {
  userId: string;
  sessionId?: string;
  sessionToken?: string;
  kind: 'web' | 'mobile';
}) {
  // Prisma 回滚不会中断等待中的 JS 回调，排空等待独立沿用注销事务原有的期限。
  const timeout = 30_000;
  const deadline = AbortSignal.timeout(timeout);
  let resume: (() => void) | undefined;
  try {
    await database.$transaction(
      async (tx) => {
        // Serialize against grants and sync writes, then revalidate the acting session under the lock.
        await tx.$queryRaw`SELECT "id" FROM "User" WHERE "id" = ${identity.userId} FOR UPDATE`;
        if (!identity.sessionId && !identity.sessionToken)
          throw new AccountDeletionError(401, 'invalid_session');
        const active = await tx.session.findFirst({
          where: {
            id: identity.sessionId,
            sessionToken: identity.sessionToken,
            userId: identity.userId,
            kind: identity.kind,
            expires: { gt: new Date() },
          },
        });
        if (!active) throw new AccountDeletionError(401, 'invalid_session');
        const { closeStripeAccount } = await import('./billing/payments-stripe');
        await closeStripeAccount(tx, identity.userId);
        const accounts = await tx.account.findMany({
          where: { userId: identity.userId, provider: 'apple' },
        });
        for (const account of accounts) {
          try {
            if (!account.encryptedAppleRefreshToken && !account.encryptedNativeAppleRefreshToken)
              throw new Error('missing_token');
            if (account.encryptedAppleRefreshToken)
              await revokeAppleToken(
                account.encryptedAppleRefreshToken,
                identity.userId,
                account.providerAccountId,
              );
            if (account.encryptedNativeAppleRefreshToken)
              await revokeAppleToken(
                account.encryptedNativeAppleRefreshToken,
                identity.userId,
                account.providerAccountId,
                nativeAppleClientId,
              );
          } catch (error) {
            logException('account.revoke', error, { userId: identity.userId });
            throw new AccountDeletionError(503, 'account_deletion_retry');
          }
        }
        const { eraseAccountStories } = await import('@/fiction');
        resume = await eraseAccountStories(tx, identity.userId, deadline);
        // FK cascades remove books and all child reading data, credentials, sessions and pending grants.
        await tx.user.delete({ where: { id: identity.userId } });
      },
      { timeout },
    );
  } catch (error) {
    logException('account.delete', error, { userId: identity.userId });
    throw error;
  } finally {
    resume?.();
  }
}
export function accountDeletionFailure(error: unknown) {
  return Response.json(
    { error: error instanceof AccountDeletionError ? error.message : 'account_deletion_retry' },
    {
      status: error instanceof AccountDeletionError ? error.status : 503,
      headers: { 'Cache-Control': 'no-store' },
    },
  );
}
