import 'server-only';
import { z } from 'zod';
import { Prisma } from '@/prisma/generated/client';
import type { Copy, Offer } from '@/api-client/billing';
import type { OrderPage, OrderSummary, PaymentSummary } from '@/api-client/orders';
import { BillingError } from './config';
import type { Tx } from './ledger';

const identifier = z
  .string()
  .trim()
  .min(1)
  .max(512)
  .regex(/^[^\u0000]+$/);
const userQuery = z.object({
  cursor: z.union([identifier, z.literal('')]).optional(),
  orderId: identifier.optional(),
});
const adminQuery = z
  .object({
    page: z.coerce.number().int().min(1).max(2147483647).default(1),
    pageSize: z.coerce.number().int().min(1).max(100).default(20),
    search: z
      .string()
      .trim()
      .max(512)
      .regex(/^[^\u0000]*$/)
      .default(''),
    userId: identifier.optional(),
    orderId: identifier.optional(),
    status: z
      .enum(['all', 'PENDING', 'FULFILLED', 'CANCELLED', 'EXPIRED', 'REFUNDED'])
      .default('all'),
    type: z
      .enum(['all', 'NEW_PURCHASE', 'RENEWAL', 'UPGRADE', 'DOWNGRADE', 'PROMO_GRANT'])
      .default('all'),
    gateway: z.enum(['all', 'STRIPE', 'APPLE', 'GOOGLE']).default('all'),
    paymentStatus: z
      .enum(['all', 'PENDING', 'SUCCEEDED', 'FAILED', 'EXPIRED', 'REFUNDED', 'REQUIRES_ACTION'])
      .default('all'),
    dateFrom: z.iso.date().optional(),
    dateTo: z.iso.date().optional(),
  })
  .refine((q) => !q.dateFrom || !q.dateTo || q.dateFrom <= q.dateTo, '结束日期不能早于起始日期');

type Row = Pick<
  OrderSummary,
  'id' | 'sku' | 'platform' | 'type' | 'status' | 'quantity' | 'amount' | 'currency'
> & {
  name: Copy;
  at: Date;
  expires: Date;
};
type AdminRow = Row & {
  wallet: string;
  customer_name: string | null;
  email: string | null;
  updated: Date;
  version: number;
  wall: string;
  variant: string;
  snapshot: Offer | null;
};
type PaymentRow = Pick<PaymentSummary, 'id' | 'gateway' | 'status' | 'amount' | 'currency'> & {
  order_id: string;
  txn: string | null;
  source: string | null;
  recurring: boolean;
  at: Date;
  expires: Date;
  updated: Date;
};
type TransactionRow = {
  id: string;
  payment_id: string;
  order_id: string;
  gateway: string;
  kind: string;
  amount: bigint;
  currency: string;
  external_id: string;
  txn: string;
  occurred_at: Date;
  event_id: string;
  at: Date;
};
type PurchaseRow = {
  order_id: string;
  payment_id: string;
  credited: bigint;
  bonus: bigint;
  reversed: bigint;
  refunded: bigint;
  amount: bigint;
  currency: string;
  period_start: Date | null;
  ends: Date | null;
  refund_at: Date | null;
  completed_at: Date;
  cycle_id: string | null;
  cycle_status: string | null;
  cycle_type: string | null;
  sequence_number: number | null;
};
type CallbackRow = {
  id: string;
  gateway: string;
  event_id: string;
  gateway_txn: string | null;
  kind: string;
  status: string;
  attempts: number;
  request_id: string | null;
  received_at: Date;
  updated_at: Date;
  processed_at: Date | null;
};
type Evidence = { payments: PaymentRow[]; transactions: TransactionRow[]; purchase?: PurchaseRow };

const columns = Prisma.sql`o.id,o.sku,o.platform,o.type,o.status,o.quantity,o.amount,o.currency,o.at,o.expires,o.offer->'name' AS name`;
const byNewest = Prisma.sql`ORDER BY o.at DESC,o.id DESC`;

function amount(value: bigint) {
  const result = Number(value);
  if (!Number.isSafeInteger(result))
    throw new RangeError('Billing amount exceeds safe integer precision');
  return result;
}

// One batch for the page, with ownership checked again on every joined record.
// The public projection below never passes through the database rows.
async function evidence(tx: Tx, rows: Row[], wallet?: string) {
  const byOrder = new Map<string, Evidence>(
    rows.map((row) => [row.id, { payments: [], transactions: [] }]),
  );
  if (!rows.length) return byOrder;
  const match = Prisma.sql`o.id IN (${Prisma.join([...byOrder.keys()])}) AND o.deleted_at IS NULL
 ${wallet === undefined ? Prisma.empty : Prisma.sql`AND o.wallet=${wallet}`}`;
  const paymentJoin = Prisma.sql`JOIN billing_order o ON o.id=p.order_id AND o.wallet=p.wallet`;
  const payments = await tx.$queryRaw<PaymentRow[]>(Prisma.sql`
   SELECT p.id,p.order_id,p.gateway,p.status,p.amount,p.currency,p.txn,
     ${wallet === undefined ? Prisma.sql`p.source` : Prisma.sql`NULL::text`} AS source,
     p.recurring,p.at,p.updated,p.expires
   FROM billing_payment p ${paymentJoin}
   WHERE ${match} AND p.deleted_at IS NULL ORDER BY p.at DESC,p.id DESC`);
  for (const row of payments) byOrder.get(row.order_id)?.payments.push(row);
  const transactions = await tx.$queryRaw<TransactionRow[]>(Prisma.sql`
   SELECT t.id,t.payment_id,t.order_id,t.gateway,t.kind,t.amount,t.currency,t.external_id,t.txn,
     t.occurred_at,t.event_id,t.at
   FROM billing_payment_transaction t
   JOIN billing_payment p ON p.id=t.payment_id AND p.order_id=t.order_id AND p.gateway=t.gateway
   ${paymentJoin}
   WHERE ${match} AND p.deleted_at IS NULL ORDER BY t.occurred_at DESC,t.id DESC`);
  for (const row of transactions) byOrder.get(row.order_id)?.transactions.push(row);
  const purchases = await tx.$queryRaw<PurchaseRow[]>(Prisma.sql`
   SELECT d.order_id,d.payment_id,d.credited,d.bonus,d.reversed,d.refunded,d.amount,d.currency,
     coalesce(c.starts,d.period_start) AS period_start,coalesce(c.expires,d.ends) AS ends,
     d.refund_at,coalesce(sd.completed_at,d.completed_at) AS completed_at,
     c.id AS cycle_id,c.status AS cycle_status,c.type AS cycle_type,c.sequence_number
   FROM billing_purchase d
   JOIN billing_order o ON o.id=d.order_id AND o.wallet=d.wallet
   JOIN billing_payment p ON p.id=d.payment_id AND p.order_id=d.order_id AND p.wallet=d.wallet
   LEFT JOIN billing_subscription_delivery sd ON sd.payment_id=d.payment_id
   LEFT JOIN billing_subscription_cycle c ON c.payment_id=d.payment_id AND c.id=sd.cycle_id
   WHERE ${match} AND p.deleted_at IS NULL`);
  for (const row of purchases) byOrder.get(row.order_id)!.purchase = row;
  return byOrder;
}

function summary(row: Row, records: Evidence): OrderSummary {
  const delivery = records.purchase;
  return {
    id: row.id,
    sku: row.sku,
    name: row.name,
    platform: row.platform,
    type: row.type,
    status: row.status,
    quantity: row.quantity,
    amount: row.amount,
    currency: row.currency,
    createdAt: row.at.toISOString(),
    expiresAt: row.expires.toISOString(),
    payments: records.payments.map((p) => ({
      id: p.id,
      gateway: p.gateway,
      status: p.status,
      amount: p.amount,
      currency: p.currency,
      transactionId: p.txn,
      subscriptionId: null,
      createdAt: p.at.toISOString(),
      expiresAt: p.expires.toISOString(),
    })),
    transactions: records.transactions.map((t) => ({
      id: t.id,
      kind: t.kind,
      amount: amount(t.amount),
      currency: t.currency,
      externalId: t.txn || t.id,
      occurredAt: t.occurred_at.toISOString(),
    })),
    delivery: delivery
      ? {
          credits: amount(delivery.credited),
          bonus: amount(delivery.bonus),
          reversed: amount(delivery.reversed),
          startsAt: delivery.period_start?.toISOString() ?? null,
          endsAt: delivery.ends?.toISOString() ?? null,
          completedAt: delivery.completed_at.toISOString(),
        }
      : null,
  };
}

export async function orderHistory(tx: Tx, wallet: string, input: unknown): Promise<OrderPage> {
  if (!wallet) throw new BillingError('login_required', '请先登录', 401);
  const { cursor, orderId } = userQuery.parse(input);
  const rows = await tx.$queryRaw<Row[]>(Prisma.sql`
   SELECT ${columns} FROM billing_order o
   WHERE o.wallet=${wallet} AND o.deleted_at IS NULL
   ${
     orderId
       ? Prisma.sql`AND o.id=${orderId}`
       : cursor
         ? Prisma.sql`
     AND (o.at,o.id)<(SELECT a.at,a.id FROM billing_order a
        WHERE a.id=${cursor} AND a.wallet=${wallet} AND a.deleted_at IS NULL)`
         : Prisma.empty
   }
   ${byNewest} LIMIT 21`);
  const page = rows.slice(0, 20);
  const records = await evidence(tx, page, wallet);
  return {
    items: page.map((row) => summary(row, records.get(row.id)!)),
    ...(rows.length > page.length ? { nextCursor: page.at(-1)!.id } : {}),
  };
}

const users = Prisma.sql`JOIN billing_wallet w ON w.id=o.wallet LEFT JOIN "User" u ON u.id=w.owner`;
function adminWhere(q: z.infer<typeof adminQuery>) {
  const filters: Prisma.Sql[] = [Prisma.sql`o.deleted_at IS NULL`];
  if (q.orderId) filters.push(Prisma.sql`o.id=${q.orderId}`);
  if (q.userId) filters.push(Prisma.sql`o.wallet=${q.userId}`);
  if (q.status !== 'all') filters.push(Prisma.sql`o.status=${q.status}`);
  if (q.type !== 'all') filters.push(Prisma.sql`o.type=${q.type}`);
  if (q.dateFrom)
    filters.push(Prisma.sql`o.at>=(${q.dateFrom}::date::timestamp AT TIME ZONE 'UTC')`);
  if (q.dateTo)
    filters.push(Prisma.sql`o.at<((${q.dateTo}::date + 1)::timestamp AT TIME ZONE 'UTC')`);
  if (q.gateway !== 'all' || q.paymentStatus !== 'all') {
    filters.push(Prisma.sql`EXISTS (SELECT 1 FROM billing_payment p WHERE p.order_id=o.id AND p.wallet=o.wallet AND p.deleted_at IS NULL
    ${q.gateway !== 'all' ? Prisma.sql`AND p.gateway=${q.gateway}` : Prisma.empty}
    ${q.paymentStatus !== 'all' ? Prisma.sql`AND p.status=${q.paymentStatus}` : Prisma.empty})`);
  }
  if (q.search) {
    const term = '%' + q.search.replace(/[\\%_]/g, '\\$&') + '%';
    filters.push(Prisma.sql`(
      o.id ILIKE ${term} OR o.sku ILIKE ${term} OR o.wallet ILIKE ${term}
      OR u.email ILIKE ${term} OR u.name ILIKE ${term} OR (o.offer->'name')::text ILIKE ${term}
      OR EXISTS (
        SELECT 1 FROM billing_payment p
        LEFT JOIN billing_payment_transaction t ON t.payment_id=p.id AND t.order_id=p.order_id
        WHERE p.order_id=o.id AND p.wallet=o.wallet AND p.deleted_at IS NULL
        AND (p.id ILIKE ${term} OR p.txn ILIKE ${term} OR p.source ILIKE ${term}
          OR t.id ILIKE ${term} OR t.external_id ILIKE ${term} OR t.event_id ILIKE ${term}
          OR t.txn ILIKE ${term})
      )
    )`);
  }
  return Prisma.join(filters, ' AND ');
}

async function callbacks(tx: Tx, id: string) {
  const rows = await tx.$queryRaw<CallbackRow[]>`
  SELECT l.id,l.gateway,l.event_id,l.gateway_txn,l.kind,l.status,l.attempts,l.request_id,l.received_at,l.updated_at,l.processed_at
  FROM billing_webhook_log l
  WHERE l.payload->>'orderId'=${id} OR EXISTS (
    SELECT 1 FROM billing_payment p
    LEFT JOIN billing_payment_transaction t ON t.payment_id=p.id AND t.order_id=p.order_id AND t.gateway=p.gateway
    WHERE p.order_id=${id} AND p.deleted_at IS NULL AND p.gateway=l.gateway
    AND (l.payload->>'paymentId'=p.id OR t.event_id=l.event_id
      OR (l.gateway_txn<>'' AND l.gateway_txn IN (p.txn,t.txn,t.external_id)))
  )
  ORDER BY l.received_at DESC,l.id DESC`;
  return rows.map((row) => ({
    id: row.id,
    gateway: row.gateway,
    eventId: row.event_id,
    transactionId: row.gateway_txn,
    kind: row.kind,
    status: row.status,
    attempts: row.attempts,
    requestId: row.request_id,
    receivedAt: row.received_at.toISOString(),
    updatedAt: row.updated_at.toISOString(),
    processedAt: row.processed_at?.toISOString() ?? null,
  }));
}

export async function adminOrders(tx: Tx, input: unknown) {
  const q = adminQuery.parse(input);
  const where = adminWhere(q);
  const page = q.orderId ? 1 : q.page;
  const pageSize = q.orderId ? 1 : q.pageSize;
  const [stats] = await tx.$queryRaw<
    { total: number; pending: number; fulfilled: number }[]
  >(Prisma.sql`
   SELECT count(*)::int total,count(*) FILTER(WHERE o.status='PENDING')::int pending,
    count(*) FILTER(WHERE EXISTS(SELECT 1 FROM billing_purchase d WHERE d.order_id=o.id AND d.wallet=o.wallet
     AND d.completed_at>=date_trunc('day',now() AT TIME ZONE 'UTC') AT TIME ZONE 'UTC'))::int fulfilled
   FROM billing_order o ${users} WHERE ${where}`);
  const revenue = await tx.$queryRaw<
    { currency: string; net: string; sandbox: boolean }[]
  >(Prisma.sql`
   SELECT upper(t.currency) currency,sum(t.amount)::text net,t.txn LIKE 'sandbox:%' AS sandbox
   FROM billing_order o ${users}
   JOIN billing_payment p ON p.order_id=o.id AND p.wallet=o.wallet AND p.deleted_at IS NULL
   JOIN billing_payment_transaction t ON t.order_id=o.id AND t.payment_id=p.id
   WHERE ${where} GROUP BY upper(t.currency),t.txn LIKE 'sandbox:%' ORDER BY 3,1`);
  const rows = await tx.$queryRaw<AdminRow[]>(Prisma.sql`
   SELECT ${columns},o.wallet,u.name customer_name,u.email,o.updated,o.version,o.wall,o.variant,
    ${q.orderId ? Prisma.sql`o.offer` : Prisma.sql`NULL::jsonb`} AS snapshot
   FROM billing_order o ${users} WHERE ${where}
   ${byNewest} LIMIT ${pageSize} OFFSET ${(page - 1) * pageSize}`);
  const records = await evidence(tx, rows);
  const events = q.orderId && rows[0] ? await callbacks(tx, rows[0].id) : [];
  const fulfilled = q.orderId && rows[0] ? records.get(rows[0].id)?.purchase : undefined;
  const effects = fulfilled
    ? await tx.$queryRaw<{ effect_key: string; completed_at: Date }[]>`
   SELECT effect_key,completed_at FROM billing_delivery_effect WHERE payment_id=${fulfilled.payment_id}
   ORDER BY completed_at,effect_key`
    : [];
  const items = rows.map((row) => {
    const data = records.get(row.id)!;
    const base = summary(row, data);
    const purchase = data.purchase;
    return {
      ...base,
      updatedAt: row.updated.toISOString(),
      version: row.version,
      wall: row.wall,
      variant: row.variant,
      customer: { id: row.wallet, name: row.customer_name, email: row.email },
      snapshot: row.snapshot,
      payments: base.payments.map((p, i) => ({
        ...p,
        subscriptionId: data.payments[i].source,
        recurring: data.payments[i].recurring,
        updatedAt: data.payments[i].updated.toISOString(),
      })),
      transactions: base.transactions.map((t, i) => ({
        ...t,
        paymentId: data.transactions[i].payment_id,
        externalId: data.transactions[i].external_id,
        transactionId: data.transactions[i].txn,
        gateway: data.transactions[i].gateway,
        eventId: data.transactions[i].event_id,
        recordedAt: data.transactions[i].at.toISOString(),
      })),
      effects: effects.map((row) => ({ key: row.effect_key, at: row.completed_at.toISOString() })),
      cycle: purchase?.cycle_id
        ? {
            id: purchase.cycle_id,
            status: purchase.cycle_status!,
            type: purchase.cycle_type!,
            sequence: purchase.sequence_number!,
          }
        : null,
      settlement: purchase
        ? {
            paymentId: purchase.payment_id,
            actual: amount(purchase.amount),
            currency: purchase.currency,
            refunded: amount(purchase.refunded),
            refundAt: purchase.refund_at?.toISOString() ?? null,
          }
        : null,
      callbacks: events,
    };
  });
  return { items, stats, revenue, page, pageSize, totalPages: Math.ceil(stats.total / pageSize) };
}
export type AdminOrders = Awaited<ReturnType<typeof adminOrders>>;
export type AdminOrder = AdminOrders['items'][number];
