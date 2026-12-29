import 'server-only';
import type { Platform } from '@/api-client/billing';
import { logException } from '@/logger';
import { database } from '@/prisma/database';
import { BillingError } from './config';
import { check, paymentStatus } from './payments-common';
import { appleLookup, reconcileAppleOrder, scanApple } from './payments-apple';
import { reconcileGoogleOrder, replayPlay, scanGoogle } from './payments-google';
import { reconcileStripeOrder, scanStripe } from './payments-stripe';
import {
  attempt,
  evidenceActor,
  unavailable,
  verified,
  type Result,
  type Tally,
  type Evidence,
  type Target,
} from './payments-evidence';

function configured(platform: Platform) {
  const status = paymentStatus();
  return platform === 'web' ? status.stripe : status[platform];
}

async function recover(id: string, action: () => Promise<Result>): Promise<Result> {
  try {
    return await action();
  } catch (error) {
    if (
      error instanceof BillingError &&
      ['payments_unavailable', 'sandbox_disabled', 'invalid_receipt', 'purchase_canceled'].includes(
        error.code,
      )
    ) {
      logException('billing.reconciliation.unavailable', error, { id });
      return unavailable(error.message);
    }
    throw error;
  }
}

export async function reconcileEvidence(id: string): Promise<Result> {
  const [e] = await database.$queryRaw<
    Evidence[]
  >`SELECT * FROM billing_store_evidence WHERE id=${id}`;
  if (!e || e.status === 'REJECTED') return unavailable('凭证不存在或已被拒绝');
  if (e.status === 'RESOLVED') return verified('凭证已处理');
  const { proof } = e;
  if (!configured(proof.platform)) return unavailable('支付渠道凭据未配置');
  return recover(id, () =>
    attempt(e, async () => {
      const actor = await evidenceActor(e);
      if (proof.platform === 'ios') await appleLookup(proof, actor);
      else await replayPlay(proof, actor, e.event_id ?? undefined);
    }),
  );
}

export async function reconcileOrder(orderId: string): Promise<Result> {
  const receipts = await database.$queryRaw<{ id: string }[]>`SELECT id FROM billing_store_evidence
    WHERE order_id=${orderId} AND status='PENDING' ORDER BY received_at`;
  let result: Result | undefined;
  for (const receipt of receipts) result = await reconcileEvidence(receipt.id);
  const [target] = await database.$queryRaw<
    Target[]
  >`SELECT o.id,p.id payment_id,o.wallet,o.platform,
    o.offer->'mapping'->>'productId' product,p.source,p.txn,o.status,p.recurring,r.holder,p.at
    FROM billing_order o JOIN billing_payment p ON p.order_id=o.id AND p.wallet=o.wallet
    LEFT JOIN billing_payment_receipts r ON r.platform=o.platform AND r.txn=p.txn
    WHERE o.id=${orderId} AND o.deleted_at IS NULL AND p.deleted_at IS NULL
    ORDER BY (p.txn IS NOT NULL) DESC,p.at DESC,p.id DESC LIMIT 1`;
  if (!target || target.status === 'CANCELLED')
    return unavailable('订单不存在、已取消或没有可用的支付记录');
  if (!configured(target.platform)) return unavailable('支付渠道凭据未配置');
  if (!target.txn && result?.outcome === 'pending') return result;
  // Disabling new sales must not discard a previously captured payment,
  // a refund or a renewal. All provider and wallet checks still apply.
  return recover(orderId, () => {
    if (target.platform === 'web') return reconcileStripeOrder(target);
    if (target.platform === 'ios') return reconcileAppleOrder(target);
    return reconcileGoogleOrder(target);
  });
}

export async function reconcileChannel(platform: Platform, from: Date, to: Date): Promise<Tally> {
  check(
    Number.isFinite(+from) && Number.isFinite(+to) && to > from,
    'Invalid channel reconciliation interval',
  );
  if (!configured(platform)) return { checked: 0, issues: 0 };
  if (platform === 'web') return scanStripe(from, to);
  if (platform === 'ios') return scanApple(from, to);
  return scanGoogle(from, to);
}
