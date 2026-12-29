import 'server-only';
import { database } from '@/prisma/database';
import { logException } from '@/logger';
import { lockWallet, transact } from './ledger';

async function sweep() {
  await transact(async (tx) => {
    await tx.$executeRaw`UPDATE billing_order SET status='EXPIRED',updated=now() WHERE status='PENDING' AND expires<=now()`;
    await tx.$executeRaw`UPDATE billing_payment SET status='EXPIRED',updated=now() WHERE status='PENDING' AND expires<=now()`;
    await tx.$executeRaw`UPDATE billing_subscription_cycle SET status='ACTIVE' WHERE status='SCHEDULED' AND starts<=now()`;
    await tx.$executeRaw`UPDATE billing_subscription_cycle SET status='EXPIRED' WHERE status='ACTIVE' AND expires<=now()`;
  });
  await database.$executeRaw`DELETE FROM billing_guest_limit WHERE expires<=now()`;
  const stale = await database.$queryRaw<
    { wallet: string }[]
  >`SELECT DISTINCT wallet FROM billing_hold WHERE state='open' AND touched<now()-interval '1 hour' LIMIT 100`;
  for (const { wallet } of stale) {
    try {
      await transact(async (tx) => {
        const [owner] = await tx.$queryRaw<
          unknown[]
        >`SELECT 1 FROM billing_wallet WHERE id=${wallet} FOR UPDATE SKIP LOCKED`;
        if (owner) await lockWallet(tx, wallet);
      });
    } catch (error) {
      logException('billing.abandoned', error, { wallet });
    }
  }
}

const worker = globalThis as typeof globalThis & { billingWorker?: boolean };
export function startBillingWorker() {
  if (worker.billingWorker) return;
  worker.billingWorker = true;
  async function tick() {
    try {
      await sweep();
    } catch (error) {
      logException('billing.sweep', error, {});
    } finally {
      setTimeout(tick, 60000).unref();
    }
  }
  void tick();
}
