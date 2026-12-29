import 'server-only';
import { randomUUID } from 'node:crypto';
import type { Tx } from './ledger';
import {
  createPaymentRecords,
  type PaymentRepository,
  type PaymentTransaction,
  type PaymentRecord,
  type OrderRecord,
} from './order-records';
import type { Offer, Platform } from '@/api-client/billing';
import { Prisma } from '@/prisma/generated/client';

export const gateways = { web: 'STRIPE', ios: 'APPLE', android: 'GOOGLE' } as const;
export type Order = OrderRecord & {
  offer: Offer;
  key: string;
  platform: Platform;
  wall: string;
  variant: string;
  version: number;
};
export type Payment = PaymentRecord & { txn: string | null; source: string | null; updated: Date };
export type CheckoutContext = {
  key: string;
  version: number;
  wall: string;
  variant: string;
  platform: Platform;
};
const orders = Prisma.sql`SELECT id,wallet AS "userId",sku AS "productId",type,status,amount,currency,quantity,
 expires AS "expiresAt",deleted_at AS "deletedAt",offer,key,platform,wall,variant,version FROM billing_order`;
const payments = Prisma.sql`SELECT id,order_id AS "orderId",wallet AS "userId",amount,currency,gateway AS "paymentGateway",
 status,recurring AS "isSubscription",expires AS "expiresAt",deleted_at AS "deletedAt",txn,source,updated FROM billing_payment`;
async function first<T>(tx: Tx, sql: Prisma.Sql) {
  return (await tx.$queryRaw<T[]>(sql))[0] ?? null;
}

// Like the Harness host, serialize drafts by customer, then attempts by order.
// The calling service already owns a Prisma transaction and wallet lock.
export function records(tx: Tx, context?: CheckoutContext) {
  const getOrder = (id: string) => first<Order>(tx, Prisma.sql`${orders} WHERE id=${id}`);
  const getPayment = (id: string) => first<Payment>(tx, Prisma.sql`${payments} WHERE id=${id}`);
  const methods: PaymentTransaction<Order, Payment> = {
    getOrder,
    getPayment,
    findReusableOrder: (d, now) =>
      first<Order>(
        tx,
        Prisma.sql`${orders} WHERE wallet=${d.userId} AND key=${context?.key} AND sku=${d.productId} AND type=${d.type} AND amount=${d.amount} AND quantity=${d.quantity} AND lower(currency)=${d.currency} AND offer=${JSON.stringify(d.productSnapshot)}::jsonb AND status='PENDING' AND expires>${now} AND deleted_at IS NULL`,
      ),
    async createOrder(d, expires) {
      if (!context) throw new Error('Missing checkout context');
      const id = randomUUID();
      await tx.$executeRaw`INSERT INTO billing_order(id,wallet,key,platform,sku,offer,version,wall,variant,expires,type,amount,currency,quantity)
     VALUES(${id},${d.userId},${context.key},${context.platform},${d.productId},${JSON.stringify(d.productSnapshot)}::jsonb,${context.version},${context.wall},${context.variant},${expires},${d.type},${d.amount},${d.currency.toUpperCase()},${d.quantity})`;
      return (await getOrder(id))!;
    },
    findReusablePayment: (d, now) =>
      first<Payment>(
        tx,
        Prisma.sql`${payments} WHERE order_id=${d.orderId} AND wallet=${d.userId} AND amount=${d.amount}
    AND lower(currency)=${d.currency} AND gateway=${d.paymentGateway} AND recurring=${d.isSubscription} AND status='PENDING' AND deleted_at IS NULL AND expires>${now} AND coalesce(extra->>'reuseKey','')=${d.reuseKey || ''} ORDER BY at DESC LIMIT 1`,
      ),
    async createPayment(d, expires) {
      const id = randomUUID();
      await tx.$executeRaw`INSERT INTO billing_payment(id,order_id,wallet,amount,currency,gateway,recurring,extra,expires)
     VALUES(${id},${d.orderId},${d.userId},${d.amount},${d.currency.toUpperCase()},${d.paymentGateway},${d.isSubscription},${JSON.stringify({ ...d.extra, reuseKey: d.reuseKey })}::jsonb,${expires})`;
      return (await getPayment(id))!;
    },
    hasPaymentAttempts: async (id) =>
      !!(await first(tx, Prisma.sql`SELECT 1 FROM billing_payment WHERE order_id=${id} LIMIT 1`)),
    hasSettledPayment: async (id) =>
      !!(await first(
        tx,
        Prisma.sql`SELECT 1 FROM billing_payment WHERE order_id=${id} AND status IN ('SUCCEEDED','REFUNDED') LIMIT 1`,
      )),
    async recordVerifiedState(p, state) {
      const changed =
        await tx.$executeRaw`UPDATE billing_payment SET status=${state.status},updated=now(),
    txn=coalesce(txn,${state.gatewayTransactionId ?? null}),source=coalesce(source,${state.gatewaySubscriptionId ?? null}),
    extra=extra||${JSON.stringify(state.rawData ?? {})}::jsonb
    WHERE id=${p.id} AND order_id=${p.orderId} AND wallet=${p.userId} AND status=${p.status}
    AND date_trunc('milliseconds',updated)=${p.updated} AND deleted_at IS NULL
    AND (txn IS NULL OR txn=${state.gatewayTransactionId ?? p.txn})
    AND (source IS NULL OR source=${state.gatewaySubscriptionId ?? p.source})`;
      return changed ? getPayment(p.id) : null;
    },
    async cancelUnattemptedOrder(o) {
      const changed =
        await tx.$executeRaw`UPDATE billing_order SET status='CANCELLED',updated=now() WHERE id=${o.id} AND status='PENDING' AND NOT EXISTS(SELECT 1 FROM billing_payment WHERE order_id=${o.id})`;
      return changed ? getOrder(o.id) : null;
    },
  };
  const repository: PaymentRepository<Order, Payment> = {
    getOrder,
    getPayment,
    async transaction(scope, work) {
      if (scope.kind === 'customer')
        await tx.$queryRaw`SELECT id FROM billing_wallet WHERE id=${scope.id} FOR UPDATE`;
      else await tx.$queryRaw`SELECT id FROM billing_order WHERE id=${scope.id} FOR UPDATE`;
      return work(methods);
    },
    async listOrders({ userId, status, limit, cursor }) {
      const items = await tx.$queryRaw<
        Order[]
      >`${orders} WHERE deleted_at IS NULL AND (${!userId} OR wallet=${userId || ''}) AND (${!status} OR status=${status || ''}) AND
   (${!cursor} OR (at,id)<(SELECT at,id FROM billing_order WHERE id=${cursor || ''} AND (${!userId} OR wallet=${userId || ''}))) ORDER BY at DESC,id DESC LIMIT ${limit + 1}`;
      return {
        items: items.slice(0, limit),
        nextCursor: items.length > limit ? items[limit - 1].id : undefined,
      };
    },
    async listPayments({ userId, orderId, status, limit, cursor }) {
      const items = await tx.$queryRaw<
        Payment[]
      >`${payments} WHERE deleted_at IS NULL AND (${!userId} OR wallet=${userId || ''}) AND (${!status} OR status=${status || ''})
    AND (${!orderId} OR order_id=${orderId || ''}) AND (${!cursor} OR (at,id)<(SELECT at,id FROM billing_payment WHERE id=${cursor || ''} AND (${!userId} OR wallet=${userId || ''}))) ORDER BY at DESC,id DESC LIMIT ${limit + 1}`;
      return {
        items: items.slice(0, limit),
        nextCursor: items.length > limit ? items[limit - 1].id : undefined,
      };
    },
  };
  const lifetime = (context?.platform === 'web' ? 32 : 30) * 60000;
  return createPaymentRecords({
    repository,
    isEnabled: async () => !!context,
    orderLifetimeMs: lifetime,
    paymentLifetimeMs: lifetime,
  });
}
