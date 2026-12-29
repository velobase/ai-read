import 'server-only';
import type { Prisma } from '@/prisma/generated/client';

export function normalizeEmail(value: string) {
  return value.trim().toLowerCase();
}

// Reserve these addresses even when the corresponding credential has been disabled.
export function reviewSecretName(email: string) {
  if (email === 'apple-review@leafread.ai') return 'LIF_APPLE_REVIEW';
  if (email === 'google-review@leafread.ai') return 'LIF_GOOGLE_REVIEW';
}

// OAuth registration, OTP registration and relay-address binding all claim the same namespace.
export async function lockEmail(tx: Prisma.TransactionClient, email: string) {
  await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended(${'email:' + email}, 0))`;
}

export function emailOwners(tx: Prisma.TransactionClient, email: string) {
  // A user who signed in with Hide My Email keeps the relay as the profile address.
  // Match both the original profile and the explicitly verified login address.
  return tx.$queryRaw<{ id: string }[]>`
    SELECT id FROM "User" WHERE lower(btrim(email)) = ${email}
    UNION
    SELECT "userId" AS id FROM "Account"
      WHERE provider = 'email' AND "providerAccountId" = ${email}`;
}
