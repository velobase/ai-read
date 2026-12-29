import 'server-only';
import { createHash, randomUUID } from 'node:crypto';
import {
  billingEnabled,
  type BillingAction,
  type BillingConfig,
  type ModelPrice,
  type Platform,
} from '@/api-client/billing';
import { database } from '@/prisma/database';
import { productionInstallationId, logException } from '@/logger';
import { creditSpendEvent } from '../appsflyer-events';
import { BillingError, freeMobileAI } from './config';
import {
  balance,
  credits,
  getConfig,
  lockWallet,
  memberships,
  quotaId,
  quotaUsed,
  progress,
  transact,
  welcome,
  type Tx,
  type Part,
} from './ledger';
import { qualify, tasks, dateKey } from './rewards';

export type Usage = { input: number; output: number; cache: number };
export function billingFailure(error: unknown) {
  if (error instanceof BillingError)
    return Response.json(
      {
        error: error.message,
        message: error.message,
        code: error.code,
        action: error.action,
        issues: error.issues,
      },
      { status: error.status, headers: { 'Cache-Control': 'no-store' } },
    );
}
export const digest = (s: string) => createHash('sha256').update(s).digest('hex');
export function requestKey(r: Request) {
  return digest(r.headers.get('idempotency-key') || randomUUID());
}
export function guestHash(request: Request) {
  const value = request.headers.get('x-fiction-guest');
  if (!value || !/^[0-9a-f-]{36}$/i.test(value))
    throw new BillingError('login_required', '请先登录', 401);
  return 'guest:' + digest(value);
}
export function requestPlatform(request: Request, cookieSession = false): Platform {
  if (cookieSession) return 'web';
  const client = request.headers.get('x-bypage-client');
  return client === 'ios' || client === 'android' ? client : 'web';
}
type Unit = { characters?: number; images?: number; seconds?: number };
type RequestCharge = Unit & {
  user: string;
  action: string;
  key: string;
  platform: Platform;
  model?: string;
};
type Reservation = RequestCharge & {
  productionInstallationId?: string | null;
  guestIp?: string;
  /** One server-defined chapter can span visible and queued batches. */
  guestUnit?: string;
  replayable?: boolean;
  billing?: Awaited<ReturnType<typeof getConfig>>;
};
type Quote = {
  productionInstallationId: string | null;
  rule: BillingAction;
  ratio: number;
  model?: ModelPrice;
  version: number;
  providerModel: string;
  platform: Platform;
  freeAI: boolean;
  billingEnabled: boolean;
  units: Unit;
};
type Row = {
  id: string;
  wallet: string;
  amount: number;
  state: string;
  action: string;
  parts: Part[];
  quote: Quote;
};
function price(q: Quote, u: Unit & { usage?: Usage }, reserving = false) {
  const { rule, model, ratio } = q;
  let quantity = 1;
  if (rule.unit === 'character') quantity = u.characters ?? 0;
  if (rule.unit === 'image') quantity = u.images ?? 1;
  if (rule.unit === 'second') quantity = u.seconds ?? 0;
  let cost = 0,
    usd = 0;
  const t = u.usage;
  if (t && model) {
    cost =
      (t.input * model.inputCost + t.output * model.outputCost + t.cache * model.cacheCost) / 1e6;
    usd =
      (t.input * model.inputPrice + t.output * model.outputPrice + t.cache * model.cachePrice) /
      1e6;
  }
  const free = model
    ? !(model.inputPrice || model.cachePrice || model.outputPrice) || !model.creditsPerUsd
    : !rule.price;
  const due =
    rule.unit === 'token'
      ? reserving
        ? free
          ? 0
          : rule.reserveCredits || 0
        : !t
          ? 0
          : model
            ? usd * model.creditsPerUsd
            : ((t.input + t.output + t.cache) * rule.price) / rule.per
      : (quantity * rule.price) / rule.per;
  const credits = Math.ceil(due * ratio);
  if (!Number.isSafeInteger(credits) || credits < 0) throw new Error('Invalid charge ' + credits);
  return { credits, listCredits: Math.ceil(due), cost, usd };
}
async function rateLimit(tx: Tx, key: string, max: number) {
  if (!max) return;
  if (
    !(await tx.$executeRaw`INSERT INTO billing_guest_limit(key,used,expires) VALUES(${key},1,now()+interval '2 days') ON CONFLICT(key) DO UPDATE SET used=billing_guest_limit.used+1 WHERE billing_guest_limit.used<${max}`)
  )
    throw new BillingError('guest_limit', '体验次数已用完，请登录', 403);
}
export async function guestCanGenerate(id: string, platform: Platform, config: BillingConfig) {
  if (!process.env.DATABASE_URL) return false;
  if (freeMobileAI(config, platform, id, 'fiction.turn')) return true;
  if (!billingEnabled(config, platform)) return false;
  if (config.actions.some((a) => a.id === 'fiction.turn' && a.guest)) return true;
  const [paid] = await database.$queryRaw<
    unknown[]
  >`SELECT 1 FROM billing_purchase WHERE wallet=${id} AND amount>refunded LIMIT 1`;
  return !!paid || (await memberships(database, id)).length > 0;
}
// The wallet lock serializes reservations across replicas. Open requests occupy
// a slot until settled or released. A chapter keeps its first use's UTC day.
async function guestQuota(tx: Tx, user: string, unit: string, limit: number, action: string) {
  const quota = 'guest-ai:' + digest(action + ':' + unit);
  if (!limit) return quota;
  const [day] = await tx.$queryRaw<{ used: number; existing: boolean }[]>`
    SELECT count(*) FILTER (WHERE first_use >= (date_trunc('day', now() AT TIME ZONE 'UTC') AT TIME ZONE 'UTC'))::int AS used,
           coalesce(bool_or(quota=${quota}),false) AS existing
    FROM (
      SELECT quota,min(created) AS first_use FROM billing_hold
      WHERE wallet=${user} AND quota LIKE 'guest-ai:%' AND state<>'released'
      GROUP BY quota
    ) AS uses`;
  if (!day.existing && day.used >= limit)
    throw new BillingError(
      'guest_limit',
      '今日游客 AI 次数已用完，请登录或明天再试。',
      403,
      action,
    );
  return quota;
}

// Explain the limit before queueing work. The worker checks again under the wallet lock.
export async function assertGuestAllowance(
  tx: Tx,
  user: string,
  unit: string,
  billing: Reservation['billing'],
  platform: Platform,
) {
  if (!user.startsWith('guest:')) return;
  if (!billing || !freeMobileAI(billing.config, platform, user, 'reading.translate'))
    throw new BillingError('login_required', '请登录后继续', 403, 'reading.translate');
  await guestQuota(tx, user, unit, billing.config.guestDaily, 'reading.translate');
}

export async function reserve(input: Reservation, transaction?: Tx): Promise<Charge | undefined> {
  const { user, action, key, platform, model, characters, images, seconds } = input;
  if (!user || !process.env.DATABASE_URL) return;
  const { config: c, version } = input.billing ?? (await getConfig());
  const active = billingEnabled(c, platform);
  const freeAI = freeMobileAI(c, platform, user, action);
  const guest = user.startsWith('guest:');
  if (guest && !freeAI && action.startsWith('reading.'))
    throw new BillingError('login_required', '请登录后继续', 403, action);
  if (!active && !freeAI) return;
  const units = { characters, images, seconds };
  const rule = c.actions.find((r) => r.id === action);
  if (!rule) throw new BillingError('action_missing', '计费项目未配置', 503, action);
  const run = async (tx: Tx) => {
    const profile = await lockWallet(tx, user);
    const [prior] = await tx.$queryRaw<
      Row[]
    >`SELECT id,state,action FROM billing_hold WHERE wallet=${user} AND key=${key}`;
    if (prior && prior.state !== 'released') {
      if (prior.action === action && prior.state === 'settled' && input.replayable)
        return 'replay' as const;
      throw new BillingError('request_conflict', '本次操作已受理，请刷新后重试', 409, action);
    }
    const plans = freeAI ? [] : await memberships(tx, user);
    await welcome(tx, profile, c, active);
    if (!guest) await tasks(tx, profile, c, '', active);
    const [paid] =
      guest && !freeAI
        ? await tx.$queryRaw<
            unknown[]
          >`SELECT 1 FROM billing_purchase WHERE wallet=${user} AND amount>refunded LIMIT 1`
        : [];
    const freeGuest = guest && !freeAI && !plans.length && !paid;
    if (freeGuest && !rule.guest)
      throw new BillingError('login_required', '请登录后继续', 403, action);
    const benefit = plans[0]?.plan.benefits.find((b) => b.action === action);
    if (!freeAI && (benefit?.access === 'deny' || (rule.memberOnly && !plans.length)))
      throw new BillingError('membership_required', '此功能需要会员权益', 402, action);
    // Waive before assigning a quota so neither member nor welcome uses are consumed.
    let ratio = rule.enabled && !freeAI ? 1 - (benefit?.discountPercent || 0) / 100 : 0;
    // The initial passage is copied from the book or story without a model call.
    let quota =
      guest && freeAI && action !== 'fiction.start'
        ? await guestQuota(tx, user, input.guestUnit ?? key, c.guestDaily, action)
        : '';
    if (benefit?.access === 'unlimited') ratio = 0;
    if (
      ratio &&
      benefit?.quota &&
      (await quotaUsed(tx, user, quotaId(plans[0]), action)) < benefit.quota
    ) {
      quota = quotaId(plans[0]);
      ratio = 0;
    }
    if (
      ratio &&
      !guest &&
      rule.freeCount > 0 &&
      (await quotaUsed(tx, user, 'welcome', action)) < rule.freeCount
    ) {
      quota = 'welcome';
      ratio = 0;
    }
    if (freeGuest && action === 'fiction.turn') {
      const today = dateKey(new Date());
      await rateLimit(tx, 'day:' + user + ':' + today, c.guestDaily);
      await rateLimit(tx, 'all:' + Math.floor(Date.now() / 60000), c.guestPerMinute);
      await rateLimit(
        tx,
        'ip:' + digest(input.guestIp || 'unknown') + ':' + today,
        c.guestDailyPerIp,
      );
      if (!c.guestWelcome) ratio = 0;
    }
    const q: Quote = {
      rule,
      productionInstallationId: guest
        ? null
        : (input.productionInstallationId ?? productionInstallationId(platform)),
      ratio,
      version,
      platform,
      freeAI,
      billingEnabled: active,
      units,
      model: c.models.find((m) => m.model === model),
      providerModel: model || '',
    };
    const amount = price(q, input, true).credits;
    if (amount && (await balance(tx, user)).available < amount) {
      if (
        c.firstPurchaseSeconds &&
        (!c.firstPurchaseActions.length || c.firstPurchaseActions.includes(action)) &&
        !profile.first_offer
      )
        await tx.$executeRaw`UPDATE billing_wallet SET first_offer=now()+make_interval(secs=>${c.firstPurchaseSeconds}::float8) WHERE id=${user} AND NOT EXISTS(SELECT 1 FROM billing_purchase WHERE wallet=${user} AND amount>0)`;
      return 'short' as const;
    }
    const id = randomUUID();
    const parts = amount
      ? await credits(tx, active).freeze({
          userId: user,
          businessId: id,
          amount,
          businessType: rule.unit === 'token' ? 'TOKEN_USAGE' : 'TASK',
          description: action,
        })
      : [];
    if (prior)
      await tx.$executeRaw`DELETE FROM billing_hold WHERE id=${prior.id} AND state='released'`;
    await tx.$executeRaw`INSERT INTO billing_hold(id,wallet,key,action,amount,parts,quota,state,quote) VALUES(${id},${user},${key},${action},${amount},${JSON.stringify(parts)}::jsonb,${quota},'open',${JSON.stringify(q)}::jsonb)`;
    return { id };
  };
  const result = await (transaction ? run(transaction) : transact(run));
  if (result === 'short')
    throw new BillingError('insufficient_credits', '积分不足，请补充后继续', 402, action);
  if (result === 'replay') return;
  return new Charge(result.id, { user, action, key, platform, model, ...units });
}

// Workflow retries use the original quote, even if rates or platform settings have changed.
export async function resumeCharge(id: string): Promise<Charge | undefined> {
  const [row] = await database.$queryRaw<
    { wallet: string; action: string; key: string; quote: Quote }[]
  >`SELECT wallet,action,key,quote FROM billing_hold WHERE id=${id} AND state='open'`;
  if (!row) return;
  return new Charge(id, {
    user: row.wallet,
    action: row.action,
    key: row.key,
    platform: row.quote.platform,
    model: row.quote.providerModel,
    ...row.quote.units,
  });
}

export class Charge {
  private timer: ReturnType<typeof setInterval>;
  constructor(
    readonly id: string,
    readonly input: RequestCharge,
  ) {
    // A worker crash leaves a recoverable hold. A long, live model request has no imposed duration limit.
    this.timer = setInterval(() => {
      void database.$executeRaw`UPDATE billing_hold SET touched=now() WHERE id=${id} AND state='open'`.catch(
        (error) => logException('billing.heartbeat', error, { id }),
      );
    }, 60000);
    this.timer.unref();
  }
  detach() {
    clearInterval(this.timer);
    return this.id;
  }
  async finish(ok: boolean, usage?: Usage, ended?: string, tx?: Tx, actual?: Unit) {
    this.detach();
    const run = async (db: Tx) => {
      const p = await lockWallet(db, this.input.user);
      const [row] = await db.$queryRaw<
        Row[]
      >`SELECT id,wallet,amount::float8,action,state,parts,quote FROM billing_hold WHERE id=${this.id} AND wallet=${p.id} FOR UPDATE`;
      if (!row || row.state !== 'open') return;
      const units = { ...row.quote.units, ...actual };
      const measured = price(row.quote, { ...units, usage });
      const charged = ok ? Math.min(row.amount, measured.credits) : 0;
      const settlement = credits(db, false, row.parts);
      if (ok) await settlement.consume({ businessId: row.id, actualAmount: charged });
      else await settlement.unfreeze({ businessId: row.id });
      const usageRecord = {
        units,
        usage,
        measured,
        missingUsage: !usage && row.quote.rule.unit === 'token',
      };
      await db.$executeRaw`UPDATE billing_hold SET charged=${charged},state=${ok ? 'settled' : 'released'},usage=${JSON.stringify(usageRecord)}::jsonb WHERE id=${row.id}`;
      // A zero hold has no credit buckets. Record one successful use without changing the balance.
      if (ok && row.quote.freeAI)
        await db.$executeRaw`INSERT INTO billing_ledger(wallet,bucket,amount,kind,action,ref) VALUES(${p.id},'',0,'ai_free',${row.action},${row.id})`;
      if (ok && row.action === 'fiction.turn' && row.quote.billingEnabled) {
        const { config } = await getConfig(db);
        if (await progress(db, p.id, 'turn', this.input.key)) {
          await db.$executeRaw`UPDATE billing_wallet SET turns=turns+1 WHERE id=${p.id}`;
          p.turns++;
          await qualify(db, p, config);
        }
        if (ended) await progress(db, p.id, 'ending', ended);
      }
      if (row.quote.productionInstallationId && charged > 0)
        await creditSpendEvent(
          db,
          p.id,
          row.quote.platform,
          row.id,
          row.action,
          charged,
          row.quote.productionInstallationId,
        );
    };
    if (tx) await run(tx);
    else await transact(run);
  }
  async cancel() {
    try {
      await this.finish(false);
    } catch (error) {
      logException('billing.release', error, { hold: this.id });
    }
  }
}
