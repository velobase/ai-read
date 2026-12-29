import 'server-only';
import type { Platform } from '@/api-client/billing';
import { syncStripe } from './payments-stripe';
import { syncStore } from './payments-store';

export { paymentStatus } from './payments-common';
export { checkout, portal } from './payments-stripe';
export { verifyStore } from './payments-store';

export async function syncPurchases(
  userId: string,
  accountToken: string,
  platform: Platform,
): Promise<void> {
  if (platform === 'web') await syncStripe(userId);
  else await syncStore(userId, accountToken, platform);
}
export { reconcileOrder, reconcileChannel, reconcileEvidence } from './payments-reconcile';
