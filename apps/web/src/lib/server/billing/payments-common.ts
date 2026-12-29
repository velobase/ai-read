import 'server-only';
import { AsyncLocalStorage } from 'node:async_hooks';
import { database } from '@/prisma/database';
import { randomUUID } from 'node:crypto';
import type { BillingConfig, Platform, PurchaseEvent } from '@/api-client/billing';
import { logException } from '@/logger';
import project from '../../../../../../expo-project.json';
import { BillingError } from './config';
import { applyPurchase, type Tx } from './ledger';

export function paymentStatus() {
  return {
    stripe: !!(
      process.env.STRIPE_WEBHOOK_SECRET?.trim() &&
      process.env.APP_ORIGIN?.trim() &&
      /^(sk|rk)_(live|test)_/.test(process.env.STRIPE_SECRET_KEY?.trim() ?? '')
    ),
    ios: !!(
      process.env.APPLE_STORE_BUNDLE_ID?.trim() &&
      process.env.APPLE_STORE_APP_ID?.trim() &&
      process.env.APPLE_STORE_ISSUER_ID?.trim() &&
      process.env.APPLE_STORE_KEY_ID?.trim() &&
      process.env.APPLE_STORE_PRIVATE_KEY?.trim()
    ),
    android: !!(
      process.env.GOOGLE_PLAY_PACKAGE_NAME?.trim() === project.androidPackage &&
      process.env.GOOGLE_PLAY_SERVICE_ACCOUNT_JSON?.trim() &&
      process.env.GOOGLE_PLAY_TOKEN_KEY?.trim() &&
      process.env.GOOGLE_PLAY_RTDN_AUDIENCE?.trim() &&
      process.env.GOOGLE_PLAY_RTDN_SERVICE_ACCOUNT?.trim() &&
      process.env.GOOGLE_PLAY_RTDN_SUBSCRIPTION?.trim()
    ),
  };
}
export function requireProvider(platform: Platform) {
  const status = paymentStatus();
  if (!(platform === 'web' ? status.stripe : status[platform])) {
    throw new BillingError('payments_unavailable', 'Payment provider is not configured', 503);
  }
}
export function check(value: unknown, reason: string): asserts value {
  if (!value) throw new Error(reason);
}
export class BadSignature extends Error {}
export function requireEnvironment(config: BillingConfig, userId: string, live: boolean) {
  if (!live && !config.sandbox && !config.sandboxAccounts.includes(userId)) {
    throw new BillingError(
      'sandbox_disabled',
      'Sandbox payments are disabled for this wallet',
      403,
    );
  }
}

export function mappingFor(config: BillingConfig, platform: Platform, id: string) {
  const matches = config.products.flatMap((product) =>
    product.mappings.flatMap((mapping) =>
      mapping.platform === platform && mapping.productId === id ? [{ product, mapping }] : [],
    ),
  );
  check(matches.length === 1, `No unique billing mapping for ${platform} product ${id}`);
  return matches[0];
}

export type Delivery = {
  requestId: string;
  eventId?: string;
  type?: string;
  txn?: string;
  paymentId?: string;
  receive(
    eventId: string,
    kind: string,
    metadata?: Record<string, string | undefined>,
  ): Promise<boolean>;
};
const activeWebhook = new AsyncLocalStorage<Delivery>();

export function trackTransaction(transaction: string, paymentId: string) {
  const current = activeWebhook.getStore();
  if (current) {
    current.txn = transaction;
    current.paymentId = paymentId;
  }
}

// The protected exception log retains provider responses. Persist the original
// error chain but never a raw SDK request, auth header, receipt or signing key.
function failure(error: unknown, seen = new Set<unknown>()): unknown {
  if (seen.has(error)) return '[Circular reference]';
  if (!(error instanceof Error)) return typeof error === 'string' ? error : undefined;
  seen.add(error);
  return {
    name: error.name,
    message: error.message,
    stack: error.stack,
    cause: failure(error.cause, seen),
  };
}

export function webhook(
  provider: 'stripe' | 'apple' | 'google',
  processDelivery: (request: Request, body: Buffer, context: Delivery) => Promise<void>,
) {
  const gateway = provider.toUpperCase();
  return async (request: Request) => {
    const requestId = request.headers.get('x-request-id') || randomUUID();
    let row: { id: string; attempts: number } | undefined;
    const context: Delivery = {
      requestId,
      async receive(eventId, kind, metadata = {}) {
        context.eventId = eventId;
        context.type = kind;
        const payload = JSON.stringify(metadata);
        [row] = await database.$queryRaw<{ id: string; attempts: number }[]>`
        INSERT INTO billing_webhook_log(id,gateway,event_id,kind,request_id,payload,status)
        VALUES (${randomUUID()},${gateway},${eventId},${kind},${requestId},${payload}::jsonb,'RECEIVED')
        ON CONFLICT(gateway,event_id) DO UPDATE SET status='RECEIVED',
          attempts=billing_webhook_log.attempts+1,updated_at=now(),request_id=EXCLUDED.request_id
        WHERE billing_webhook_log.status<>'PROCESSED' RETURNING id,attempts`;
        if (!row) return false;
        await database.$executeRaw`UPDATE billing_webhook_log SET status='PROCESSING',updated_at=now()
        WHERE id=${row.id} AND attempts=${row.attempts} AND status='RECEIVED'`;
        return true;
      },
    };
    try {
      const body = Buffer.from(await request.arrayBuffer());
      await activeWebhook.run(context, () => processDelivery(request, body, context));
      if (row)
        await database.$executeRaw`UPDATE billing_webhook_log SET status='PROCESSED',
        gateway_txn=COALESCE(${context.txn ?? null},gateway_txn),updated_at=now(),processed_at=now(),
        payload=payload||${JSON.stringify({ paymentId: context.paymentId })}::jsonb
        WHERE id=${row.id}`;
      return Response.json({ received: true });
    } catch (error) {
      logException('billing.webhook.' + provider, error, { ...context });
      if (row)
        try {
          await database.$executeRaw`UPDATE billing_webhook_log SET status='FAILED',
          gateway_txn=COALESCE(${context.txn ?? null},gateway_txn),updated_at=now(),processed_at=now(),
          payload=payload||${JSON.stringify({ paymentId: context.paymentId })}::jsonb,
          error=${JSON.stringify(failure(error) ?? { message: String(error) })}::jsonb
          WHERE id=${row.id} AND attempts=${row.attempts} AND status<>'PROCESSED'`;
        } catch (logError) {
          logException('billing.webhook.persistFailure', logError, {
            requestId,
            gateway,
            eventId: context.eventId,
          });
        }
      return Response.json(
        { received: false },
        { status: error instanceof BadSignature ? 401 : 503 },
      );
    }
  };
}

type Receipt = {
  holder: string;
  source: string | null;
  sku: string;
  amount: bigint | null;
  currency: string | null;
  paid_at: Date | null;
  refunded: bigint;
  full_refund: boolean;
  refund_at: Date | null;
  refund_event: string | null;
  lifecycle: 'cancel' | 'resume' | 'expire' | 'extend' | null;
  lifecycle_at: Date | null;
  lifecycle_event: string | null;
  starts: Date | null;
  ends: Date | null;
};

// Caller holds the wallet lock. Notification identity is separate from the
// purchase identity: polling, retry and webhook can all describe one charge.
// A refund or cancellation arriving first stays pending on the same row.
export async function recordPayment(tx: Tx, holder: string, e: PurchaseEvent) {
  const { platform, transaction, sku, subscriptionId, eventId, occurredAt } = e;
  if (subscriptionId) {
    const bound = await tx.$executeRaw`INSERT INTO billing_payment_sources (platform,source,holder)
      VALUES (${platform},${subscriptionId},${holder})
      ON CONFLICT (platform,source) DO UPDATE SET holder=excluded.holder
      WHERE billing_payment_sources.holder=excluded.holder OR
        (${platform}<>'web' AND EXISTS (
          SELECT 1 FROM billing_identity previous JOIN billing_identity incoming ON incoming.wallet=previous.wallet
          WHERE previous.account_token=billing_payment_sources.holder AND incoming.account_token=excluded.holder
            AND previous.wallet=${e.userId}))`;
    check(bound === 1, 'Subscription already bound to a different store account');
  }
  await tx.$executeRaw`INSERT INTO billing_payment_receipts (platform,txn,holder,source,sku)
    VALUES (${platform},${transaction},${holder},${subscriptionId ?? null},${sku}) ON CONFLICT DO NOTHING`;
  const [row] = await tx.$queryRaw<Receipt[]>`SELECT * FROM billing_payment_receipts
    WHERE platform=${platform} AND txn=${transaction} FOR UPDATE`;
  check(
    row && row.holder === holder && row.sku === sku && row.source === (subscriptionId ?? null),
    'Store transaction account, product, or subscription mismatch',
  );
  if (row.paid_at && (e.type === 'pack' || e.type === 'renew' || e.type === 'trial')) {
    check(
      Number(row.amount) === e.amountMinor &&
        row.currency === e.currency &&
        (!row.starts || (e.start && +row.starts === +e.start)),
      'Store changed settlement facts',
    );
    return;
  }
  if (
    row.lifecycle === e.type &&
    row.ends?.getTime() === e.end?.getTime() &&
    row.lifecycle_at &&
    row.lifecycle_at <= occurredAt
  )
    return;
  const fresh = await tx.$executeRaw`INSERT INTO billing_payment_deliveries(platform,event_id,txn)
    VALUES (${platform},${eventId},${transaction}) ON CONFLICT DO NOTHING`;
  if (!fresh) {
    const [previous] = await tx.$queryRaw<
      { txn: string }[]
    >`SELECT txn FROM billing_payment_deliveries WHERE platform=${platform} AND event_id=${eventId}`;
    check(previous?.txn === transaction, 'Conflicting delivery id');
    return;
  }
  if (e.type === 'pack' || e.type === 'renew' || e.type === 'trial') {
    check(
      Number.isSafeInteger(e.amountMinor) &&
        (e.type === 'trial' ? e.amountMinor === 0 : e.amountMinor > 0) &&
        /^[A-Z]{3}$/.test(e.currency),
      'Invalid settled amount or currency',
    );
    check(!row.starts || (e.start && +row.starts === +e.start), 'Settlement period mismatch');
    check(
      !row.currency || e.currency === row.currency,
      'Refund currency does not match settlement',
    );
    check(row.full_refund || Number(row.refunded) <= e.amountMinor, 'Refund exceeds settlement');
    await tx.$executeRaw`UPDATE billing_payment_receipts SET amount=${e.amountMinor},
      currency=${e.currency}, paid_at=${occurredAt}, starts=${e.start ?? null},
      ends=COALESCE(ends,${e.end ?? null}), refunded=CASE WHEN full_refund THEN ${e.amountMinor} ELSE refunded END
      WHERE platform=${platform} AND txn=${transaction}`;
    await applyPurchase(tx, { ...e, eventId: transaction + ':paid' });
    if (row.lifecycle && row.lifecycle_at && row.lifecycle_event) {
      await applyPurchase(tx, {
        ...e,
        type: row.lifecycle,
        occurredAt: row.lifecycle_at,
        eventId: row.lifecycle_event,
        end: row.ends ?? e.end,
      });
    }
    if ((row.full_refund || row.refunded > 0n) && row.refund_event && row.refund_at) {
      await applyPurchase(tx, {
        ...e,
        type: 'refund',
        eventId: row.refund_event,
        occurredAt: row.refund_at,
        fullRefund: row.full_refund,
        refundedMinor: row.full_refund ? e.amountMinor : Number(row.refunded),
        cumulative: true,
      });
    }
    return;
  }
  if (e.type === 'refund' || e.type === 'revoke' || e.type === 'refund_reversed') {
    check(
      !row.currency || !e.currency || row.currency === e.currency,
      'Refund currency conflicts with purchase',
    );
    const reversed = e.type === 'refund_reversed';
    const amount = Number(row.amount ?? 0);
    const refunded = reversed ? 0 : e.fullRefund && row.paid_at ? amount : (e.refundedMinor ?? 0);
    check(
      Number.isSafeInteger(refunded) && refunded >= 0 && (!row.paid_at || refunded <= amount),
      'Invalid cumulative refund amount',
    );
    if (platform === 'web' || platform === 'android') {
      // Stripe and Google Play return cumulative confirmed refund amounts. Older snapshots can only have a smaller total.
      if (refunded <= Number(row.refunded) && (!e.fullRefund || row.full_refund)) return;
      if (row.refund_at && row.refund_at > occurredAt) e = { ...e, occurredAt: row.refund_at };
    } else if (
      row.refund_at &&
      (row.refund_at > occurredAt || (+row.refund_at === +occurredAt && !reversed))
    )
      return;
    const full = !reversed && (!!e.fullRefund || (amount > 0 && refunded === amount));
    await tx.$executeRaw`UPDATE billing_payment_receipts SET refunded=${refunded},full_refund=${full},
      refund_at=${e.occurredAt},refund_event=${eventId},currency=COALESCE(currency,${e.currency || null})
      WHERE platform=${platform} AND txn=${transaction}`;
    if (row.paid_at && (row.full_refund !== full || Number(row.refunded) !== refunded)) {
      await applyPurchase(tx, {
        ...e,
        amountMinor: amount,
        currency: row.currency!,
        fullRefund: full,
        cumulative: true,
        refundedMinor: refunded,
        start: row.starts ?? e.start,
        end: row.ends ?? e.end,
      });
    }
    return;
  }
  check(subscriptionId, 'Lifecycle event requires a subscription');
  if (row.full_refund && e.type !== 'expire') return;
  check(e.start && (!row.starts || +row.starts === +e.start), 'Subscription period mismatch');
  if (
    row.lifecycle_at &&
    (row.lifecycle_at > occurredAt ||
      (+row.lifecycle_at === +occurredAt && row.lifecycle === 'expire'))
  )
    return;
  await tx.$executeRaw`UPDATE billing_payment_receipts SET lifecycle=${e.type},lifecycle_at=${occurredAt},
    lifecycle_event=${eventId},starts=COALESCE(starts,${e.start}),ends=COALESCE(${e.end ?? null},ends)
    WHERE platform=${platform} AND txn=${transaction}`;
  if (row.paid_at)
    await applyPurchase(tx, {
      ...e,
      amountMinor: Number(row.amount),
      currency: row.currency!,
      start: row.starts ?? e.start,
      end: e.end ?? row.ends ?? undefined,
    });
}
