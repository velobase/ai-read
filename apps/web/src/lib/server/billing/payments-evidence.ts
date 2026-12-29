import 'server-only';
import { AsyncLocalStorage } from 'node:async_hooks';
import { createHash, randomUUID } from 'node:crypto';
import type { Platform } from '@/api-client/billing';
import { database } from '@/prisma/database';
import { logException } from '@/logger';
import { accountTokenOwner, type Tx } from './ledger';
import { BillingError } from './config';
import type { Actor } from './payments-native';

export type Result = { outcome: 'verified' | 'pending' | 'unavailable'; reason: string };
export type Tally = { checked: number; issues: number };
export type Target = {
  id: string;
  payment_id: string;
  wallet: string;
  platform: Platform;
  product: string;
  source: string | null;
  txn: string | null;
  status: string;
  recurring: boolean;
  holder: string | null;
  at: Date;
};
export type AppleProof = {
  platform: 'ios';
  transactionId: string;
  live?: boolean;
  notification?: string;
  time?: number;
};
export type PlayProof = {
  platform: 'android';
  encrypted: string;
  digest: string;
  recurring: boolean;
  productId?: string;
  orderId?: string;
  voided?: boolean;
};
type Proof = (AppleProof | PlayProof) & { expectedPayment?: string; expectedProduct?: string };
export type Evidence = {
  id: string;
  proof: Proof;
  owner_token: string | null;
  payment_id: string | null;
  event_id: string | null;
  status: 'PENDING' | 'RESOLVED' | 'REJECTED';
};
export const verified = (reason: string): Result => ({ outcome: 'verified', reason });
export const pending = (reason: string): Result => ({ outcome: 'pending', reason });
export const unavailable = (reason: string): Result => ({ outcome: 'unavailable', reason });

type Capture = { id: string; txn?: string };
const capture = new AsyncLocalStorage<Capture>();

// Write separately before lookup. A failed provider request or rolled-back
// grant must leave a retryable receipt. Queue jobs only ever carry the UUID.
export async function remember(proof: Proof, actor?: Actor, eventId?: string) {
  if (actor)
    proof = { ...proof, expectedPayment: actor.paymentId, expectedProduct: actor.productId };
  const gateway = proof.platform === 'ios' ? 'APPLE' : 'GOOGLE';
  const owner = actor?.accountToken ?? null;
  const paymentId = actor?.paymentId ?? null;
  let orderId: string | null = null;
  if (paymentId && actor) {
    const [hint] = await database.$queryRaw<
      { order_id: string }[]
    >`SELECT p.order_id FROM billing_payment p
      JOIN billing_order o ON o.id=p.order_id AND o.wallet=p.wallet
      WHERE p.wallet=${actor.userId} AND p.id=${paymentId} AND p.gateway=${gateway}
      AND o.offer->'mapping'->>'productId'=${actor.productId ?? ''}`;
    if (!hint) throw new BillingError('invalid_receipt', 'Unrelated payment reference', 409);
    orderId = hint.order_id;
  }
  const key = createHash('sha256')
    .update(
      JSON.stringify([
        gateway,
        owner,
        paymentId,
        eventId,
        actor?.productId,
        proof.platform === 'ios' ? proof.transactionId : proof.digest,
      ]),
    )
    .digest('hex');
  const [row] = await database.$queryRaw<Evidence[]>`INSERT INTO billing_store_evidence
      (id,platform,fingerprint,owner_token,payment_id,order_id,event_id,proof)
    VALUES (${randomUUID()},${proof.platform},${key},${owner},${paymentId},${orderId},
      ${eventId ?? null},${JSON.stringify(proof)}::jsonb)
    ON CONFLICT(fingerprint) DO UPDATE SET proof=excluded.proof,updated_at=now(),status='PENDING'
    RETURNING *`;
  return row;
}

// The verified channel, transaction and wallet have all been checked by this point.
// For a renewal the store token points to the initial payment, while the ledger
// assigns the new transaction its own order and payment.
export async function linkEvidence(tx: Tx, platform: Platform, txn: string) {
  const row = capture.getStore();
  if (!row) return;
  const matched = await tx.$executeRaw`UPDATE billing_store_evidence e SET
    order_id=p.order_id,payment_id=p.payment_id,updated_at=now()
    FROM billing_purchase p WHERE e.id=${row.id} AND p.platform=${platform} AND p.txn=${txn}`;
  if (matched !== 1) throw new Error('No fulfillment for verified store receipt');
  row.txn = txn;
}

export async function evidenceActor(e: Evidence): Promise<Actor | undefined> {
  if (!e.owner_token) return;
  const userId = await accountTokenOwner(database, e.owner_token);
  if (!userId) throw new BillingError('invalid_receipt', 'Unknown payment owner', 409);
  return {
    userId,
    accountToken: e.owner_token,
    paymentId: e.proof.expectedPayment,
    productId: e.proof.expectedProduct,
  };
}
export async function attempt(e: Evidence, run: () => Promise<void>): Promise<Result> {
  const ctx: Capture = { id: e.id };
  await database.$executeRaw`UPDATE billing_store_evidence SET attempts=attempts+1,updated_at=now() WHERE id=${e.id}`;
  try {
    await capture.run(ctx, run);
    if (!ctx.txn) return pending('渠道尚未确认付款');
    await database.$transaction(async (tx) => {
      await tx.$executeRaw`UPDATE billing_store_evidence SET status='RESOLVED',updated_at=now(),
        proof=proof-'encrypted' WHERE id=${e.id}`;
      if (e.event_id)
        await tx.$executeRaw`UPDATE billing_webhook_log SET status='PROCESSED',gateway_txn=${ctx.txn},
        processed_at=now(),updated_at=now() WHERE gateway=${e.proof.platform === 'ios' ? 'APPLE' : 'GOOGLE'}
        AND event_id=${e.event_id} AND status<>'PROCESSED'`;
    });
    return verified('商店交易已核实并履约');
  } catch (error) {
    if (error instanceof BillingError && error.code === 'purchase_pending') {
      logException('billing.reconciliation.pending', error, { evidenceId: e.id });
      return pending(error.message);
    }
    if (
      error instanceof BillingError &&
      ['invalid_receipt', 'purchase_canceled'].includes(error.code)
    )
      await database.$executeRaw`UPDATE billing_store_evidence SET status='REJECTED',proof=proof-'encrypted',updated_at=now()
        WHERE id=${e.id} AND status='PENDING'`;
    if (error instanceof BillingError && error.code === 'purchase_canceled' && !e.owner_token) {
      logException('billing.reconciliation.canceled', error, { evidenceId: e.id });
      return unavailable(error.message);
    }
    throw error;
  }
}

export async function inspectChannel(
  tally: Tally,
  scope: string,
  id: string,
  inspect: () => Promise<void>,
) {
  tally.checked++;
  try {
    await inspect();
  } catch (error) {
    tally.issues++;
    logException('billing.reconciliation.item', error, { scope, id });
  }
}
