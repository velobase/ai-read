import 'server-only';
import { capture, fulfill, refundOrder } from './orders';
import { randomBytes, randomUUID } from 'node:crypto';
import { createCredits } from './credits';
import { database } from '@/prisma/database';
import type { Prisma } from '@/prisma/generated/client';
import type {
  BillingConfig,
  BillingProduct,
  Entry,
  Member,
  PurchaseEvent,
  Wallet,
  Platform,
} from '@/api-client/billing';
import { initialConfig, normalizeConfig, BillingError } from './config';
import { storeEvent } from '../appsflyer-events';

export type Tx = Prisma.TransactionClient;
export const transact = <T>(run: (tx: Tx) => Promise<T>) =>
  database.$transaction(run, { timeout: 20000 });
export async function getConfig(tx: Tx = database) {
  const [r] = await tx.$queryRaw<
    { version: number; config: BillingConfig }[]
  >`SELECT version,config FROM billing_config ORDER BY version DESC LIMIT 1`;
  return r
    ? { version: r.version, config: normalizeConfig(r.config) }
    : { version: 0, config: initialConfig };
}
export type Profile = {
  id: string;
  invite: string;
  invited_by: string | null;
  created: Date;
  tags: string[];
  welcomed: boolean;
  turns: number;
  qualified: boolean;
  first_offer: Date | null;
};
export type Bucket = {
  id: string;
  kind: 'limited' | 'permanent' | 'subscription' | 'reward';
  amount: number;
  expires: Date | null;
};
export type Part = { bucket: string; amount: number };
export async function accountTokenOwner(tx: Tx, id: string) {
  const [r] = await tx.$queryRaw<
    { wallet: string }[]
  >`SELECT wallet FROM billing_identity WHERE account_token=${id}`;
  return r?.wallet ?? null;
}
export async function lockWallet(tx: Tx, id: string) {
  const guest = id.startsWith('guest:');
  if (guest && !/^guest:[a-f0-9]{64}$/.test(id))
    throw new BillingError('invalid_guest', '无效的访客身份', 401);
  await tx.$executeRaw`INSERT INTO billing_wallet(id,owner,invite) VALUES (${id},${guest ? null : id},${randomBytes(10).toString('hex')}) ON CONFLICT(id) DO NOTHING`;
  const [p] = await tx.$queryRaw<Profile[]>`SELECT * FROM billing_wallet WHERE id=${id} FOR UPDATE`;
  if (!p) throw new BillingError('missing_account', '账号不存在', 404);
  await tx.$executeRaw`INSERT INTO billing_identity(wallet,original,account_token) VALUES(${id},${id},${randomUUID()}) ON CONFLICT(original) DO NOTHING`;
  const [identity] = await tx.$queryRaw<
    { wallet: string; account_token: string }[]
  >`SELECT wallet,account_token FROM billing_identity WHERE original=${id}`;
  if (identity.wallet !== id)
    throw new BillingError('guest_linked', '游客账号已合并，请重新登录', 401);
  const abandoned = await tx.$queryRaw<
    { id: string; parts: Part[] }[]
  >`UPDATE billing_hold SET state='released',charged=0 WHERE wallet=${id} AND state='open' AND touched<now()-interval '1 hour'
    AND NOT EXISTS (SELECT 1 FROM "StoryAction" WHERE "holdId"=billing_hold.id AND state='running')
    RETURNING id,parts`;
  for (const a of abandoned) await credits(tx, false, a.parts).unfreeze({ businessId: a.id });
  const stale = await tx.$queryRaw<
    Bucket[]
  >`SELECT id,amount::float8 FROM billing_bucket WHERE wallet=${id} AND expires<=now() AND amount>0`;
  for (const b of stale) await move(tx, id, b.id, -b.amount, 'expire', '', b.id);
  return { ...p, accountToken: identity.account_token };
}
export type Locked = Awaited<ReturnType<typeof lockWallet>>;
export async function welcome(tx: Tx, w: Profile, c: BillingConfig, enabled = c.enabled) {
  if (!w.welcomed && enabled) {
    await tx.$executeRaw`UPDATE billing_wallet SET welcomed=true WHERE id=${w.id}`;
    const n = w.id.startsWith('guest:') ? c.guestWelcome : c.welcome;
    if (n)
      await credits(tx, enabled).grant({
        userId: w.id,
        wallet: w.id.startsWith('guest:') ? 'permanent:guest-welcome' : 'permanent',
        amount: n,
        outerBizId: 'welcome',
        businessType: 'FREE_TRIAL',
        source: 'grant',
        description: 'welcome',
      });
    w.welcomed = true;
  }
}
export async function move(
  tx: Tx,
  id: string,
  bucket: string,
  amount: number,
  kind: string,
  action: string,
  ref: string,
  expires: Date | null = null,
) {
  if (!Number.isSafeInteger(amount)) throw new Error('Invalid credit amount ' + amount);
  const type = bucket.split(':')[0];
  if (amount >= 0)
    await tx.$executeRaw`INSERT INTO billing_bucket(wallet,id,kind,amount,expires) VALUES(${id},${bucket},${type},${amount},${expires}) ON CONFLICT(wallet,id) DO UPDATE SET amount=billing_bucket.amount+EXCLUDED.amount`;
  else if (
    !(await tx.$executeRaw`UPDATE billing_bucket SET amount=amount+${amount} WHERE wallet=${id} AND id=${bucket} AND amount>=${-amount}`)
  )
    throw new BillingError('insufficient_credits', '余额不足', 402, action);
  await tx.$executeRaw`INSERT INTO billing_ledger(wallet,bucket,amount,kind,action,ref) VALUES(${id},${bucket},${amount},${kind},${action},${ref})`;
}
export async function buckets(tx: Tx, id: string) {
  return tx.$queryRaw<
    Bucket[]
  >`SELECT id,kind,amount::float8,expires FROM billing_bucket WHERE wallet=${id} AND amount>0 AND (expires IS NULL OR expires>now()) ORDER BY expires NULLS LAST,(kind='subscription') DESC,(id='permanent:guest-welcome') DESC,id`;
}
export async function debit(
  tx: Tx,
  id: string,
  amount: number,
  kind: string,
  action: string,
  ref: string,
  first = '',
) {
  const list = await buckets(tx, id);
  if (first) list.sort((a, b) => Number(b.id === first) - Number(a.id === first));
  const parts: Part[] = [];
  for (const b of list) {
    if (!amount) break;
    if (b.kind === 'reward') continue;
    const cost = Math.min(amount, b.amount);
    await move(tx, id, b.id, -cost, kind, action, ref);
    parts.push({ bucket: b.id, amount: cost });
    amount -= cost;
  }
  if (amount && kind !== 'refund')
    throw new BillingError('insufficient_credits', '积分余额不足', 402, action);
  return parts;
}
export function credits(tx: Tx, enabled: boolean, reserved?: Part[]) {
  const settle = async (ref: string, actual?: number) => {
    const [hold] = await tx.$queryRaw<
      { wallet: string; amount: number }[]
    >`SELECT wallet,amount::float8 FROM billing_hold WHERE id=${ref} FOR UPDATE`;
    if (!hold || !reserved || hold.amount !== reserved.reduce((n, p) => n + p.amount, 0))
      throw new Error('Invalid freeze ' + ref);
    await release(tx, hold.wallet, reserved, actual ?? hold.amount, ref);
  };
  return createCredits<Part[]>({
    enabled,
    ledger: {
      grant: ({ userId, wallet, amount, outerBizId, source, description, expiresAt }) =>
        move(
          tx,
          userId,
          wallet || 'permanent',
          amount,
          source || 'grant',
          description || '',
          outerBizId,
          expiresAt,
        ),
      freeze: ({ userId, amount, description, businessId }) =>
        debit(tx, userId, amount, 'reserve', description || '', businessId),
      consume: ({ businessId, actualAmount }) => settle(businessId, actualAmount),
      unfreeze: ({ businessId }) => settle(businessId, 0),
    },
  });
}
async function release(tx: Tx, id: string, parts: Part[], used: number, ref: string) {
  let unused = parts.reduce((n, p) => n + p.amount, 0) - used;
  if (unused < 0 || used < 0) throw new Error('Invalid settlement ' + ref);
  const releases: Part[] = [];
  for (const part of parts) {
    const n = Math.min(used, part.amount);
    if (part.amount > n) releases.push({ bucket: part.bucket, amount: part.amount - n });
    if (part.amount > n) await move(tx, id, part.bucket, part.amount - n, 'release', '', ref);
    used -= n;
  }
  const claims = await tx.$queryRaw<
    { platform: string; txn: string; amount: number }[]
  >`DELETE FROM billing_clawback WHERE hold_id=${ref} RETURNING platform,txn,amount::float8`;
  for (const claim of claims) {
    const amount = Math.min(claim.amount, unused);
    if (!amount) break;
    let actual = 0;
    for (const part of releases) {
      const n = Math.min(part.amount, amount - actual);
      if (!n) continue;
      await move(tx, id, part.bucket, -n, 'refund', '', claim.txn);
      part.amount -= n;
      actual += n;
      if (actual === amount) break;
    }
    await tx.$executeRaw`UPDATE billing_purchase SET reversed=reversed+${actual} WHERE platform=${claim.platform} AND txn=${claim.txn} AND wallet=${id}`;
    unused -= actual;
  }
}
export async function balance(tx: Tx, id: string) {
  const result: Wallet = {
    available: 0,
    permanent: 0,
    limited: 0,
    reward: 0,
    held: 0,
    subscription: 0,
    expiring: [],
  };
  for (const row of await buckets(tx, id)) {
    result[row.kind] += row.amount;
    if (row.kind !== 'reward') result.available += row.amount;
    if (row.expires)
      result.expiring.push({ amount: row.amount, expiresAt: row.expires.toISOString() });
  }
  const [h] = await tx.$queryRaw<
    { held: number }[]
  >`SELECT coalesce(sum(amount),0)::float8 AS held FROM billing_hold WHERE wallet=${id} AND state='open'`;
  result.held = h.held;
  return result;
}
export async function history(tx: Tx, id: string, cursor = '') {
  if (cursor && !/^\d{1,18}$/.test(cursor)) throw new BillingError('cursor', '无效页码');
  const rows = await tx.$queryRaw<
    (Omit<Entry, 'at'> & { at: Date })[]
  >`SELECT id::text,kind,action,amount::float8,at,bucket FROM billing_ledger WHERE wallet=${id} AND id<${cursor || '9223372036854775807'}::bigint ORDER BY billing_ledger.id DESC LIMIT 51`;
  const entries = rows.slice(0, 50).map((r) => ({ ...r, at: r.at.toISOString() }));
  return { entries, cursor: rows.length > 50 ? entries.at(-1)!.id : '' };
}
export type Subscription = {
  platform: Platform | 'admin';
  source: string;
  starts: Date;
  ends: Date;
  renewing: boolean;
  sku: string;
  plan: BillingProduct;
  updated: Date;
};
export async function memberships(tx: Tx, id: string) {
  return tx.$queryRaw<
    Subscription[]
  >`SELECT * FROM billing_subscription WHERE wallet=${id} AND starts<=now() AND ends>now() ORDER BY (plan->>'rank')::int DESC,ends DESC`;
}
export function quotaId(sub: Subscription) {
  return sub.platform + ':' + sub.source + ':' + sub.starts.toISOString();
}
export async function quotaUsed(tx: Tx, id: string, quota: string, action: string) {
  const [r] = await tx.$queryRaw<
    { n: number }[]
  >`SELECT count(*)::int n FROM billing_hold WHERE wallet=${id} AND quota=${quota} AND action=${action} AND state<>'released'`;
  return r.n;
}
export async function membership(tx: Tx, id: string): Promise<Member | null> {
  const active = await memberships(tx, id);
  const s = active[0];
  if (!s) return null;
  const p = s.plan;
  const mapping =
    p.mappings.find((m) => m.platform === s.platform && m.enabled) ??
    p.mappings.find((m) => m.platform === s.platform);
  const remaining: Record<string, number> = {};
  for (const b of p.benefits)
    if (b.quota)
      remaining[b.action] = Math.max(0, b.quota - (await quotaUsed(tx, id, quotaId(s), b.action)));
  return {
    sku: p.sku,
    platform: s.platform,
    endsAt: s.ends.toISOString(),
    renewing: s.renewing,
    name: p.name,
    rank: p.rank,
    group: p.group,
    period: p.period,
    changeTo: p.changeTo,
    remaining,
    productId: mapping?.productId || '',
    basePlan: mapping?.basePlan || '',
  };
}
export async function operation(
  tx: Tx,
  id: string,
  key: string,
  op: string,
  actor: string,
  reason: string,
  data: unknown = {},
) {
  const inserted =
    await tx.$executeRaw`INSERT INTO billing_operation(wallet,key,operation,actor,reason,data) VALUES(${id},${key},${op},${actor},${reason},${JSON.stringify(data)}::jsonb) ON CONFLICT DO NOTHING`;
  if (!inserted) {
    const [same] =
      (await tx.$queryRaw`SELECT 1 FROM billing_operation WHERE wallet=${id} AND key=${key} AND operation=${op} AND actor=${actor} AND data=${JSON.stringify(data)}::jsonb`) as unknown[];
    if (!same) throw new BillingError('conflict', '请求编号已被使用', 409);
  }
  return !!inserted;
}
export async function progress(tx: Tx, id: string, event: string, subject: string) {
  return tx.$executeRaw`INSERT INTO billing_progress(wallet,event,subject) VALUES(${id},${event},${subject}) ON CONFLICT DO NOTHING`;
}
export async function applyPurchase(tx: Tx, event: PurchaseEvent): Promise<void> {
  const { userId: id, platform, transaction: txn, type, sku, occurredAt: at } = event;
  const profile = await lockWallet(tx, id);
  if (
    !(await tx.$executeRaw`INSERT INTO billing_event(wallet,platform,id,type,at) VALUES(${id},${platform},${event.eventId},${type},${at}) ON CONFLICT DO NOTHING`)
  )
    return;
  const source = event.subscriptionId || '';
  if (['refund', 'revoke', 'refund_reversed'].includes(type)) {
    await reverse(tx, event);
    return;
  }
  if (type === 'cancel' || type === 'resume' || type === 'expire' || type === 'extend') {
    if (!event.start || !source) throw new Error('Missing period for subscription event');
    if (type === 'expire' || type === 'extend')
      await tx.$executeRaw`UPDATE billing_subscription_cycle c SET status=CASE WHEN ${type === 'expire'} THEN 'EXPIRED' ELSE 'ACTIVE' END, expires=CASE WHEN ${type === 'expire'} THEN LEAST(expires,${event.end || at}) ELSE GREATEST(expires,${event.end || at}) END FROM billing_purchase p WHERE p.payment_id=c.payment_id AND p.platform=${platform} AND p.txn=${txn} AND p.wallet=${id} AND c.status<>'REFUNDED'`;
    await tx.$executeRaw`UPDATE billing_subscription SET updated=${at},renewing=CASE WHEN ${type === 'extend'} THEN renewing ELSE ${type === 'resume'} END,ends=CASE WHEN ${type === 'expire'} THEN LEAST(ends,${event.end || at}) WHEN ${type === 'extend'} THEN GREATEST(ends,${event.end || at}) ELSE ends END WHERE wallet=${id} AND platform=${platform} AND source=${source} AND updated<=${at} AND starts=${event.start}`;
    return;
  }
  const [past] = await tx.$queryRaw<
    { wallet: string; sku: string }[]
  >`SELECT wallet,sku FROM billing_purchase WHERE platform=${platform} AND txn=${txn}`;
  if (past) {
    if (past.wallet !== id || past.sku !== sku)
      throw new Error('Payment already assigned to a different wallet or SKU');
    return;
  }
  const { config, version } = await getConfig(tx);
  const base = config.products.find((p) => p.sku === sku);
  if (!base) throw new Error('Unknown payment SKU ' + sku);
  const { order, paymentId } = await capture(tx, event, base, version);
  const p = { ...order.offer, mappings: [order.offer.mapping] };
  if ((type === 'pack') !== (p.kind === 'pack'))
    throw new Error('Payment type does not match product');
  let credited = p.credits,
    bucket = 'permanent';
  let applyMembership: (() => Promise<number>) | undefined;
  if (type !== 'pack') {
    const { start, end } = event;
    if (!source || !start || !end || end <= start) throw new Error('Missing subscription period');
    const [sub] = await tx.$queryRaw<
      (Subscription & { wallet: string })[]
    >`SELECT * FROM billing_subscription WHERE platform=${platform} AND source=${source} FOR UPDATE`;
    if (sub && sub.wallet !== id) throw new Error('Subscription owner conflict');
    bucket = 'subscription:' + platform;
    const stale =
      sub &&
      (sub.starts > start || (sub.starts.getTime() === start.getTime() && sub.updated >= at));
    if (stale || end <= new Date()) credited = 0;
    else {
      applyMembership =
        () => tx.$executeRaw`INSERT INTO billing_subscription(platform,source,wallet,sku,starts,ends,renewing,updated,plan) VALUES(${platform},${source},${id},${sku},${start},${end},true,${at},${JSON.stringify(p)}::jsonb)
   ON CONFLICT(platform,source) DO UPDATE SET sku=EXCLUDED.sku,starts=EXCLUDED.starts,ends=EXCLUDED.ends,renewing=true,updated=EXCLUDED.updated,plan=EXCLUDED.plan WHERE billing_subscription.wallet=EXCLUDED.wallet`;
      const [held] = await tx.$queryRaw<
        { total: number }[]
      >`SELECT coalesce(sum((part->>'amount')::bigint),0)::float8 total FROM billing_hold h CROSS JOIN LATERAL jsonb_array_elements(h.parts) part WHERE h.wallet=${id} AND state='open' AND part->>'bucket'=${bucket}`;
      const left = (await buckets(tx, id)).find((b) => b.id === bucket)?.amount || 0;
      credited = type === 'trial' ? 0 : Math.max(0, p.credits - left - held.total);
    }
  }
  const bonus =
    type !== 'trial' && (type === 'pack' || applyMembership) ? order.offer.bonus || 0 : 0;
  credited += bonus;
  await tx.$executeRaw`INSERT INTO billing_purchase(order_id,payment_id,platform,txn,wallet,source,sku,at,amount,currency,credited,campaign,bonus,original_bucket,period_start,plan,ends)
 VALUES(${order.id},${paymentId},${platform},${txn},${id},${source},${sku},${at},${event.amountMinor},${event.currency},${credited},${order.offer.campaign || ''},${bonus},${bucket},${event.start || null},${JSON.stringify(p)}::jsonb,${event.end || null})`;
  const grant = async () => {
    if (credited)
      await credits(tx, config.enabled).settleGrant({
        userId: id,
        wallet: bucket,
        amount: credited,
        source: type === 'pack' ? 'purchase' : 'subscription',
        businessType: type === 'pack' ? 'ORDER' : 'SUBSCRIPTION',
        description: sku,
        outerBizId: paymentId,
      });
  };
  await fulfill(tx, event, order, paymentId, credited, grant, applyMembership);
  if (order.wall)
    await tx.$executeRaw`INSERT INTO billing_exposure VALUES(${id},${order.version},${order.wall},${order.variant},'purchase',${sku},now()) ON CONFLICT DO NOTHING`;
  if (profile.invited_by && event.amountMinor > 0)
    await progress(tx, profile.invited_by, 'friend_paid', id);
  await storeEvent(tx, event);
}
async function reverse(tx: Tx, e: PurchaseEvent) {
  const { platform, transaction: txn, userId: id, occurredAt: at } = e;
  const [r] = await tx.$queryRaw<
    {
      sku: string;
      original_bucket: string;
      source: string;
      credited: number;
      reversed: number;
      amount: number;
      refunded: number;
      refund_at: Date | null;
      ends: Date | null;
      period_start: Date | null;
    }[]
  >`SELECT sku,source,original_bucket,credited::float8,reversed::float8,amount::float8,refunded::float8,refund_at,ends,period_start FROM billing_purchase WHERE wallet=${id} AND platform=${platform} AND txn=${txn} FOR UPDATE`;
  if (!r) throw new Error('Payment reversal prior to fulfillment ' + txn);
  if (r.refund_at && r.refund_at > at) return;
  const undo = e.type === 'refund_reversed';
  const full = !!e.fullRefund || e.type === 'revoke';
  const amount = undo
    ? 0
    : full
      ? r.amount
      : Math.min(r.amount, Math.max(r.refunded, e.refundedMinor || 0));
  const target = undo
    ? 0
    : full
      ? r.credited
      : r.amount
        ? Number((BigInt(r.credited) * BigInt(amount)) / BigInt(r.amount))
        : 0;
  await refundOrder(tx, e, amount - r.refunded, full || amount === r.amount);
  let reversed = r.reversed;
  if (undo || amount > r.refunded || !r.refund_at)
    await tx.$executeRaw`DELETE FROM billing_clawback WHERE platform=${platform} AND txn=${txn}`;
  if (undo && reversed) {
    await move(tx, id, r.original_bucket, reversed, 'refund_reversed', r.sku, txn);
    reversed = 0;
  } else if (target > reversed && (amount > r.refunded || !r.refund_at)) {
    const parts = await debit(tx, id, target - reversed, 'refund', r.sku, txn, r.original_bucket);
    reversed += parts.reduce((n, p) => n + p.amount, 0);
    let shortfall = target - reversed;
    if (shortfall > 0) {
      const holds = await tx.$queryRaw<
        { id: string; available: number }[]
      >`SELECT h.id,(h.amount-coalesce(sum(c.amount),0))::float8 available FROM billing_hold h LEFT JOIN billing_clawback c ON c.hold_id=h.id WHERE h.wallet=${id} AND h.state='open' AND h.amount>0 GROUP BY h.id ORDER BY h.created,h.id`;
      for (const hold of holds) {
        const part = Math.min(shortfall, hold.available);
        if (part > 0)
          await tx.$executeRaw`INSERT INTO billing_clawback(hold_id,platform,txn,amount) VALUES(${hold.id},${platform},${txn},${part})`;
        shortfall -= part;
        if (!shortfall) break;
      }
    }
  }
  await tx.$executeRaw`UPDATE billing_purchase SET reversed=${reversed},refunded=${amount},refund_at=${at} WHERE platform=${platform} AND txn=${txn}`;
  if (r.source && r.ends && (undo || full || amount === r.amount)) {
    await tx.$executeRaw`UPDATE billing_subscription SET ends=${undo ? r.ends : at},renewing=false,updated=${at} WHERE wallet=${id} AND platform=${platform} AND source=${r.source} AND starts=${r.period_start} AND sku=${r.sku} AND updated<=${at}`;
  }
  await storeEvent(tx, e, amount - r.refunded);
}
