import 'server-only';
import type { BillingProduct, Mapping, PurchaseEvent } from '@/api-client/billing';
import { linkEvidence } from './payments-evidence';
import { BillingError } from './config';
import { accountTokenOwner, getConfig, lockWallet, transact, type Tx } from './ledger';
import {
  check,
  mappingFor,
  recordPayment,
  requireEnvironment,
  trackTransaction,
} from './payments-common';

export type NativePlatform = 'ios' | 'android';
export type Receipt = {
  paymentId?: string;
  productId: string;
  transactionId?: string;
  purchaseToken?: string;
  signedTransaction?: string;
};
export type Actor = {
  userId: string;
  accountToken: string;
  productId?: string;
  paymentId?: string;
};
export type Fact = {
  platform: NativePlatform;
  live: boolean;
  holder: string;
  productId: string;
  orderId: string;
  recurring: boolean;
  source?: string;
  plan?: string;
  currency: string;
  amount: number;
  trial?: boolean;
  purchased: Date;
  expires?: Date;
  refunded?: number;
  revoked?: boolean;
  reversed?: boolean;
  state?: 'cancel' | 'resume' | 'expire';
  effectiveEnd?: Date;
  at: Date;
  reference: string;
};
export function minorUnits(currency: string, units: bigint, precision: number) {
  check(
    /^[A-Z]{3}$/.test(currency) && Intl.supportedValuesOf('currency').includes(currency),
    'Unrecognized store currency',
  );
  const digits = new Intl.NumberFormat('en', { style: 'currency', currency }).resolvedOptions()
    .maximumFractionDigits!;
  const scaled = units * 10n ** BigInt(digits);
  const divisor = 10n ** BigInt(precision);
  check(
    scaled >= 0 && scaled % divisor === 0n && scaled / divisor <= BigInt(Number.MAX_SAFE_INTEGER),
    'Store amount cannot be represented in currency minor units',
  );
  return Number(scaled / divisor);
}

export function invalidReceipt(message: string): never {
  throw new BillingError('invalid_receipt', message, 409);
}

export async function settleStore(
  fact: Fact,
  caller?: Actor,
  bind?: (tx: Tx, product: BillingProduct, mapping: Mapping) => Promise<void>,
) {
  const { platform, live, holder, productId, orderId, purchased, expires, at } = fact;
  if (caller?.paymentId && caller.paymentId !== holder)
    invalidReceipt('Store payment reference mismatch');
  if (caller?.productId && caller.productId !== productId) invalidReceipt('Store product mismatch');
  check(
    orderId &&
      holder &&
      Number.isFinite(+purchased) &&
      Number.isFinite(+at) &&
      (!fact.recurring || (fact.source && expires && expires > purchased)),
    'Missing store identity or subscription period',
  );
  const prefix = live ? 'live:' : 'sandbox:';
  const transaction = prefix + orderId;
  trackTransaction(transaction, holder);
  const subscriptionId = fact.recurring ? prefix + fact.source : undefined;
  await transact(async (tx) => {
    const userId = await accountTokenOwner(tx, holder);
    if (!userId || (caller && caller.userId !== userId))
      invalidReceipt('Purchase belongs to a different account');
    await lockWallet(tx, userId);
    // A guest may have joined the signed-in wallet since checkout. Resolve
    // both UUIDs under lock instead of trusting client-supplied aliases.
    if (
      (await accountTokenOwner(tx, holder)) !== userId ||
      (caller && (await accountTokenOwner(tx, caller.accountToken)) !== userId)
    )
      invalidReceipt('The purchase account has changed');
    const [binding] = await tx.$queryRaw<{ order_id: string }[]>`SELECT p.order_id
      FROM billing_identity i JOIN billing_payment p ON p.id=i.account_token AND p.wallet=i.wallet
      JOIN billing_order o ON o.id=p.order_id AND o.wallet=i.wallet
      WHERE i.account_token=${holder} AND i.original=('payment:'||p.id) AND p.wallet=${userId}
        AND p.gateway=${platform === 'ios' ? 'APPLE' : 'GOOGLE'} AND o.platform=${platform}`;
    if (!binding) invalidReceipt('Unbound store payment');
    const { config } = await getConfig(tx);
    requireEnvironment(config, userId, live);
    const { product, mapping } = mappingFor(config, platform, productId);
    check(fact.recurring === (product.kind === 'subscription'), 'Store product type mismatch');
    if (platform === 'android' && fact.recurring)
      check(fact.plan && mapping.basePlan === fact.plan, 'Google Play base plan mismatch');
    await bind?.(tx, product, mapping);
    const event: PurchaseEvent = {
      userId,
      platform,
      transaction,
      subscriptionId,
      paymentId: holder,
      productId,
      sku: product.sku,
      eventId: transaction + ':settled',
      occurredAt: purchased,
      type: fact.recurring ? (fact.trial ? 'trial' : 'renew') : 'pack',
      start: purchased,
      end: expires,
      amountMinor: fact.amount,
      currency: fact.currency,
    };
    await recordPayment(tx, holder, event);
    await linkEvidence(tx, platform, transaction);
    const id = transaction + ':' + fact.reference;
    if (fact.reversed || fact.revoked || fact.refunded) {
      await recordPayment(tx, holder, {
        ...event,
        type: fact.reversed ? 'refund_reversed' : 'refund',
        eventId: id + ':refund',
        occurredAt: at,
        cumulative: true,
        refundedMinor: fact.reversed ? 0 : (fact.refunded ?? fact.amount),
        fullRefund: !fact.reversed && (!!fact.revoked || fact.refunded === fact.amount),
      });
    }
    const activeEnd = fact.effectiveEnd ?? expires;
    if (activeEnd && fact.state !== 'expire' && !fact.revoked) {
      const [current] = await tx.$queryRaw<
        { ends: Date }[]
      >`SELECT ends FROM billing_subscription WHERE platform=${platform}
        AND source=${subscriptionId} AND starts=${purchased} AND wallet=${userId}`;
      if (current && current.ends < activeEnd)
        await recordPayment(tx, holder, {
          ...event,
          type: 'extend',
          end: activeEnd,
          eventId: id + ':extend',
          occurredAt: at,
        });
    }
    if (fact.state) {
      await recordPayment(tx, holder, {
        ...event,
        type: fact.state,
        eventId: id + ':' + fact.state,
        occurredAt: at,
        end: fact.effectiveEnd ?? expires,
      });
    }
  });
}
