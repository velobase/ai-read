import 'server-only';
import { database } from '@/prisma/database';
import type { Prisma } from '@/prisma/generated/client';
import { authConfigured, emailConfigured } from './auth-config';

type Platform = 'web' | 'ios' | 'android';
const fields = {
  loginEnabled: true,
  androidLoginEnabled: true,
  bindingEnabled: true,
  version: true,
} as const;
type Settings = Prisma.EmailAuthSettingsGetPayload<{ select: typeof fields }>;

export async function readEmailSettings() {
  const settings = await database.emailAuthSettings.findUniqueOrThrow({
    where: { id: 1 },
    select: fields,
  });
  return { ...settings, configured: emailConfigured() };
}

export async function emailAccess(platform: Platform | null = 'web') {
  if (!emailConfigured() || !authConfigured())
    return { loginEnabled: false, bindingEnabled: false };
  const settings = await readEmailSettings();
  return {
    loginEnabled:
      platform === 'android'
        ? settings.androidLoginEnabled
        : platform !== null && settings.loginEnabled,
    bindingEnabled: settings.bindingEnabled,
  };
}

// A switch update must wait for in-flight challenge transactions on every replica.
// Concurrent sends and verifications can share the lock.
export async function emailActionEnabled(
  tx: Prisma.TransactionClient,
  platform: Platform,
  binding: boolean,
) {
  const [policy] = await tx.$queryRaw<{ enabled: boolean }[]>`
    SELECT CASE WHEN ${binding} THEN binding_enabled
                WHEN ${platform === 'android'} THEN android_login_enabled
                ELSE login_enabled END AS enabled
    FROM email_auth_settings WHERE id = 1 FOR SHARE`;
  return policy?.enabled === true;
}

export async function saveEmailSettings(actor: string, input: Settings) {
  const { version, ...switches } = input;
  return database.$transaction(async (tx) => {
    const [settings] = await tx.emailAuthSettings.updateManyAndReturn({
      where: { id: 1, version },
      data: { ...switches, version: { increment: 1 }, updatedBy: actor },
      select: fields,
    });
    if (!settings) return null;
    // Retire only codes covered by a disabled switch. Binding codes always have a session.
    const retired: Prisma.EmailChallengeWhereInput[] = [];
    if (!switches.loginEnabled) retired.push({ sessionId: null, platform: { in: ['web', 'ios'] } });
    if (!switches.androidLoginEnabled) retired.push({ sessionId: null, platform: 'android' });
    if (!switches.bindingEnabled) retired.push({ sessionId: { not: null } });
    if (retired.length) {
      await tx.emailChallenge.updateMany({
        where: { digest: { not: null }, OR: retired },
        data: { digest: null },
      });
    }
    return { ...settings, configured: emailConfigured() };
  });
}
