import 'server-only';
import { createSubscriptionDeliveries, type DeliveryPlan } from './delivery';
import { randomUUID } from 'node:crypto';
import type { BillingProduct, Offer, Platform, PurchaseEvent } from '@/api-client/billing';
import type { Tx } from './ledger';
import { records, gateways, type CheckoutContext, type Order } from './order-repository';
import type { OrderType } from './order-records';
import { BillingError } from './config';

export async function openOrder(
  tx: Tx,
  userId: string,
  offer: Offer,
  type: OrderType,
  ctx: CheckoutContext,
) {
  const service = records(tx, ctx);
  const { amountMinor: amount, currency } = offer.mapping;
  const order = await service.createOrder({
    userId,
    productId: offer.sku,
    type,
    amount,
    currency,
    quantity: 1,
    productSnapshot: offer,
  });
  const payment = await service.preparePayment({
    userId,
    orderId: order.id,
    amount,
    currency,
    paymentGateway: gateways[ctx.platform],
    isSubscription: offer.kind === 'subscription',
    reuseKey: ctx.key,
  });
  if (ctx.platform !== 'web' && type !== 'RENEWAL') {
    // Both native stores echo a UUID in verified evidence. It identifies a
    // particular prepared attempt, including when two identical SKUs are bought.
    await tx.$executeRaw`INSERT INTO billing_identity(account_token,wallet,original) VALUES(${payment.id},${userId},${'payment:' + payment.id}) ON CONFLICT(account_token) DO NOTHING`;
  }
  return { orderId: order.id, paymentId: payment.id, offer: order.offer };
}

export async function abandonPayment(tx: Tx, userId: string, key: string, platform: Platform) {
  // A user dismissing the sheet is not a provider cancellation. Expire the
  // local quote only. A genuine delayed store success can still be fulfilled.
  const [order] = await tx.$queryRaw<
    { id: string }[]
  >`UPDATE billing_order SET expires=now(),status='EXPIRED',updated=now() WHERE wallet=${userId} AND key=${key} AND platform=${platform} AND status='PENDING' RETURNING id`;
  if (order)
    await tx.$executeRaw`UPDATE billing_payment SET status='EXPIRED',updated=now(),expires=now() WHERE order_id=${order.id} AND status='PENDING'`;
}

async function cash(
  tx: Tx,
  e: PurchaseEvent,
  orderId: string,
  paymentId: string,
  kind: string,
  amount: number,
) {
  const gateway = gateways[e.platform];
  const externalId = kind.startsWith('REFUND') ? kind + ':' + e.eventId : 'charge:' + e.transaction;
  await tx.$executeRaw`INSERT INTO billing_payment_transaction(id,gateway,external_id,kind,amount,currency,order_id,payment_id,source,txn,occurred_at,event_id)
 VALUES(${randomUUID()},${gateway},${externalId},${kind},${amount},${e.currency},${orderId},${paymentId},${e.subscriptionId ?? null},${e.transaction},${e.occurredAt},${e.eventId})`;
}

async function recurringOrder(
  tx: Tx,
  e: PurchaseEvent,
  p: BillingProduct,
  version: number,
  previous: Order,
) {
  if (e.type === 'pack' || !e.subscriptionId || !e.start || !e.end || p.kind !== 'subscription')
    throw new Error('Non-recurring purchase cannot reuse a payment');
  const mapping = p.mappings.find((m) => m.platform === e.platform && m.productId === e.productId);
  if (!mapping) throw new Error('Unknown renewal product');
  const { mappings: _m, bonusLimit: _b, ...base } = p;
  const offer: Offer = {
    ...base,
    bonus: 0,
    campaign: '',
    expiresAt: '',
    label: { en: '', 'zh-CN': '' },
    mapping: { ...mapping, amountMinor: e.amountMinor, currency: e.currency },
  };
  const [active] = await tx.$queryRaw<
    { sku: string; rank: number }[]
  >`SELECT sku,(plan->>'rank')::int AS rank FROM billing_subscription WHERE platform=${e.platform} AND source=${e.subscriptionId} AND wallet=${e.userId}`;
  const type =
    (active?.sku ?? previous.productId) === p.sku
      ? 'RENEWAL'
      : (active?.rank ?? previous.offer.rank) > p.rank
        ? 'DOWNGRADE'
        : 'UPGRADE';
  // Provider-initiated subscription cycles create their own order/attempt
  // even if new sales have been switched off since the original purchase.
  const ctx = {
    key: 'cycle:' + e.platform + ':' + e.transaction,
    platform: e.platform,
    wall: '',
    variant: '',
    version,
  };
  const { orderId, paymentId } = await openOrder(tx, e.userId, offer, type, ctx);
  const order = await records(tx).getOrder(e.userId, orderId);
  return { order, paymentId };
}

// Only authenticated, server-verified gateway evidence is accepted here.
// The payment update, immutable cash movement, and fulfillment commit together.
export async function capture(tx: Tx, e: PurchaseEvent, product: BillingProduct, version: number) {
  if (!e.paymentId || !e.productId)
    throw new Error('Verified purchase has no prepared payment or product');
  const service = records(tx);
  const anchor = await service.getPayment(e.userId, e.paymentId);
  let order = await service.getOrder(e.userId, anchor.orderId);
  const gateway = gateways[e.platform];
  if (
    order.platform !== e.platform ||
    anchor.paymentGateway !== gateway ||
    anchor.isSubscription !== (e.type !== 'pack')
  )
    throw new Error('Wrong payment gateway or order type');
  if (e.checkoutKey && order.key !== e.checkoutKey) throw new Error('Checkout reference mismatch');
  let paymentId = anchor.id;
  let kind = e.type === 'pack' ? 'ONE_OFF_CHARGE' : 'SUBSCRIPTION_INITIAL_CHARGE';
  if (anchor.txn && anchor.txn !== e.transaction) {
    if (!anchor.source || anchor.source !== e.subscriptionId || !anchor.isSubscription)
      throw new Error('Payment already bound to another charge');
    ({ order, paymentId } = await recurringOrder(tx, e, product, version, order));
    kind = 'SUBSCRIPTION_RENEWAL_CHARGE';
  }
  if (
    order.productId !== e.sku ||
    order.offer.mapping.productId !== e.productId ||
    order.status === 'CANCELLED'
  )
    throw new Error('Unrelated or cancelled order');
  if (e.platform === 'web' && (order.currency !== e.currency || order.amount !== e.amountMinor))
    throw new Error('Stripe amount or currency mismatch');
  if (order.status === 'FULFILLED' || order.status === 'REFUNDED')
    throw new Error('Order already fulfilled');
  // StoreKit and Play can localize the store price and currency. Preserve the
  // configured quote on the order and the verified local amount on cash flow.
  const result = await service.recordVerifiedState({
    paymentId,
    gateway,
    status: 'SUCCEEDED',
    gatewayTransactionId: e.transaction,
    gatewaySubscriptionId: e.subscriptionId,
    rawData: { amount: e.amountMinor, currency: e.currency, productId: e.productId },
  });
  if (!result.applied) throw new BillingError('payment_conflict', '支付状态已变更', 409);
  await cash(tx, e, order.id, paymentId, kind, e.amountMinor);
  return { order, paymentId };
}

export async function fulfill(
  tx: Tx,
  e: PurchaseEvent,
  order: Order,
  paymentId: string,
  credits: number,
  grant: () => Promise<void>,
  applyMembership?: () => Promise<number>,
) {
  if (e.start && e.end && e.subscriptionId) {
    const source = e.subscriptionId,
      starts = e.start,
      expires = e.end;
    const cycleId = e.platform + ':' + e.transaction;
    const status =
      !applyMembership || expires <= new Date()
        ? 'EXPIRED'
        : starts > new Date()
          ? 'SCHEDULED'
          : 'ACTIVE';
    const service = createSubscriptionDeliveries<Tx>({
      async prepare(identity, makePlan) {
        const [saved] = await tx.$queryRaw<
          { plan: DeliveryPlan; completed_at: Date | null; wallet: string; source: string }[]
        >`SELECT d.plan,d.completed_at,p.wallet,p.source FROM billing_subscription_delivery d JOIN billing_purchase p ON p.payment_id=d.payment_id WHERE d.payment_id=${paymentId} FOR UPDATE`;
        if (saved) {
          if (saved.wallet !== identity.userId || saved.source !== identity.subscriptionId)
            throw new Error('Delivery owner conflict');
          const done = await tx.$queryRaw<
            { effect_key: string }[]
          >`SELECT effect_key FROM billing_delivery_effect WHERE payment_id=${paymentId}`;
          return {
            ...identity,
            plan: saved.plan,
            completedEffectKeys: done.map((r) => r.effect_key),
            completedAt: saved.completed_at,
          };
        }
        const plan = await makePlan(tx);
        if (status === 'ACTIVE')
          await tx.$executeRaw`UPDATE billing_subscription_cycle SET status='EXPIRED' WHERE platform=${e.platform} AND source=${source} AND status='ACTIVE' AND starts<=${starts}`;
        await tx.$executeRaw`INSERT INTO billing_subscription_cycle(id,platform,source,sequence_number,payment_id,type,status,starts,expires,plan)
     SELECT ${cycleId},${e.platform},${source},coalesce(max(sequence_number),0)+1,${paymentId},${e.type === 'trial' ? 'TRIAL' : order.type},${status},${starts},${expires},${JSON.stringify(order.offer)}::jsonb
     FROM billing_subscription_cycle WHERE platform=${e.platform} AND source=${source}`;
        await tx.$executeRaw`INSERT INTO billing_subscription_delivery(payment_id,cycle_id,plan) VALUES(${paymentId},${cycleId},${JSON.stringify(plan)}::jsonb)`;
        return { ...identity, plan, completedEffectKeys: [], completedAt: null };
      },
      async acknowledge(identity, key, result) {
        await tx.$executeRaw`INSERT INTO billing_delivery_effect(payment_id,effect_key,result) VALUES(${identity.key},${key},${JSON.stringify(result)}::jsonb)`;
      },
      async complete(identity) {
        if (
          !(await tx.$executeRaw`UPDATE billing_subscription_delivery d SET completed_at=now() WHERE payment_id=${identity.key} AND NOT EXISTS (
     SELECT 1 FROM jsonb_array_elements(d.plan->'effects') effect WHERE NOT EXISTS(SELECT 1 FROM billing_delivery_effect r WHERE r.payment_id=d.payment_id AND r.effect_key=effect->>'key'))`)
        )
          throw new Error('Unacknowledged delivery effects ' + paymentId);
      },
    });
    await service.settle(
      { key: paymentId, userId: e.userId, subscriptionId: source },
      async (): Promise<DeliveryPlan> => ({
        cycleId,
        context: { sku: e.sku, orderId: order.id },
        effects: [
          {
            key: 'membership',
            kind: 'MEMBERSHIP',
            payload: {
              source,
              starts: starts.toISOString(),
              expires: expires.toISOString(),
              status,
            },
          },
          { key: 'credits', kind: 'CREDITS', payload: { credits } },
        ],
      }),
      async (effect) => {
        if (effect.kind === 'MEMBERSHIP') {
          if (applyMembership && !(await applyMembership()))
            throw new Error('Subscription changed during delivery');
        } else if (effect.kind === 'CREDITS') await grant();
        else throw new Error('Unrecognized delivery effect ' + effect.key);
        return effect.payload;
      },
    );
  } else {
    await grant();
    await tx.$executeRaw`INSERT INTO billing_delivery_effect(payment_id,effect_key,result) VALUES(${paymentId},'credits',${JSON.stringify({ credits })}::jsonb)`;
  }
  if (
    !(await tx.$executeRaw`UPDATE billing_order SET status='FULFILLED',paid=true,updated=now() WHERE id=${order.id} AND NOT paid AND status IN ('PENDING','EXPIRED')`)
  )
    throw new Error('Concurrent fulfillment ' + order.id);
}

export async function refundOrder(tx: Tx, e: PurchaseEvent, delta: number, full: boolean) {
  const [paid] = await tx.$queryRaw<
    { payment_id: string; order_id: string }[]
  >`SELECT payment_id,order_id FROM billing_purchase WHERE platform=${e.platform} AND txn=${e.transaction} AND wallet=${e.userId}`;
  if (!paid) throw new Error('Refund missing fulfilled order');
  const { payment_id: paymentId, order_id: orderId } = paid;
  const undo = e.type === 'refund_reversed';
  if (delta || full || undo)
    await cash(tx, e, orderId, paymentId, undo ? 'REFUND_REVERSED' : 'REFUND', -delta);
  if (undo) {
    // Only an explicit verifier-confirmed refund reversal can reopen a refund.
    await tx.$executeRaw`UPDATE billing_payment SET status='SUCCEEDED',updated=now() WHERE id=${paymentId} AND status='REFUNDED'`;
    await tx.$executeRaw`UPDATE billing_order SET status='FULFILLED',updated=now() WHERE id=${orderId} AND status='REFUNDED'`;
  } else if (full) {
    await records(tx).recordVerifiedState({
      paymentId,
      gateway: gateways[e.platform],
      status: 'REFUNDED',
      gatewayTransactionId: e.transaction,
      gatewaySubscriptionId: e.subscriptionId,
    });
    await tx.$executeRaw`UPDATE billing_order SET status='REFUNDED',updated=now() WHERE id=${orderId} AND paid`;
  }
  if (undo || full)
    await tx.$executeRaw`UPDATE billing_subscription_cycle SET status=CASE WHEN ${!undo} THEN 'REFUNDED' WHEN expires<=now() THEN 'EXPIRED' ELSE 'ACTIVE' END WHERE payment_id=${paymentId}`;
}
