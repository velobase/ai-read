import 'server-only';
import { database } from '@/prisma/database';
import type { Prisma } from '@/prisma/generated/client';
import { authConfigured, emailConfigured } from './auth-config';

const fields = { loginEnabled: true, bindingEnabled: true, version: true } as const;

export async function readEmailSettings() {
  const settings = await database.emailAuthSettings.findUniqueOrThrow({
    where: { id: 1 },
    select: fields,
  });
  return { ...settings, configured: emailConfigured() };
}

export async function emailAccess() {
  if (!emailConfigured() || !authConfigured())
    return { loginEnabled: false, bindingEnabled: false };
  const { loginEnabled, bindingEnabled } = await readEmailSettings();
  return { loginEnabled, bindingEnabled };
}

// A switch update must wait for in-flight challenge transactions on every replica.
// Concurrent sends and verifications can share the lock.
export async function emailActionEnabled(tx: Prisma.TransactionClient, binding: boolean) {
  const [policy] = await tx.$queryRaw<{ enabled: boolean }[]>`
    SELECT CASE WHEN ${binding} THEN binding_enabled ELSE login_enabled END AS enabled
    FROM email_auth_settings WHERE id = 1 FOR SHARE`;
  return policy?.enabled === true;
}

export async function saveEmailSettings(
  actor: string,
  input: { loginEnabled: boolean; bindingEnabled: boolean; version: number },
) {
  const { loginEnabled, bindingEnabled, version } = input;
  return database.$transaction(async (tx) => {
    const [settings] = await tx.emailAuthSettings.updateManyAndReturn({
      where: { id: 1, version },
      data: { loginEnabled, bindingEnabled, version: { increment: 1 }, updatedBy: actor },
      select: fields,
    });
    if (!settings) return null;
    // Do not let an outstanding code become usable again when a switch is re-enabled.
    if (!loginEnabled || !bindingEnabled) {
      await tx.emailChallenge.updateMany({
        where: {
          digest: { not: null },
          // Login codes have no session, linking codes belong to an existing session.
          ...(loginEnabled && { sessionId: { not: null } }),
          ...(bindingEnabled && { sessionId: null }),
        },
        data: { digest: null },
      });
    }
    return { ...settings, configured: emailConfigured() };
  });
}
