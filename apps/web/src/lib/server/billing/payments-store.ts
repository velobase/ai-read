import 'server-only';
import type { Platform } from '@/api-client/billing';
import { database } from '@/prisma/database';
import { accountTokenOwner } from './ledger';
import { requireProvider } from './payments-common';
import { invalidReceipt, type Receipt } from './payments-native';
import { verifyApple, syncApple } from './payments-apple';
import { verifyPlay, syncPlay } from './payments-google';

export async function verifyStore(
  userId: string,
  accountToken: string,
  platform: Platform,
  receipt: Receipt,
) {
  if (
    platform === 'web' ||
    !receipt.productId ||
    (await accountTokenOwner(database, accountToken)) !== userId
  )
    invalidReceipt('Missing or invalid purchase account');
  requireProvider(platform);
  const actor = {
    userId,
    accountToken,
    productId: receipt.productId,
    paymentId: receipt.paymentId,
  };
  if (platform === 'ios') await verifyApple(actor, receipt);
  else await verifyPlay(actor, receipt);
}

export async function syncStore(userId: string, accountToken: string, platform: 'ios' | 'android') {
  if ((await accountTokenOwner(database, accountToken)) !== userId)
    invalidReceipt('Invalid app account');
  requireProvider(platform);
  const actor = { userId, accountToken };
  if (platform === 'ios') await syncApple(actor);
  else await syncPlay(actor);
}
