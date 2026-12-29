import 'server-only';
import { createHash, randomUUID } from 'node:crypto';
import {
  billingEnabled,
  type BillingAction,
  type ModelPrice,
  type Platform,
} from '@/api-client/billing';
import { database } from '@/prisma/database';
import { logException } from '@/logger';
import { BillingError } from './config';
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
export function usageOf(data: unknown): Usage | undefined {
  const u = data as {
    prompt_tokens?: number;
    completion_tokens?: number;
    prompt_tokens_details?: { cached_tokens?: number };
    input?: number;
    output?: number;
    cacheRead?: number;
    cacheWrite?: number;
  };
  if (!u || typeof u !== 'object') return;
  const input = u.prompt_tokens ?? u.input,
    output = u.completion_tokens ?? u.output;
  if (typeof input !== 'number' || typeof output !== 'number') return;
  const cache = u.prompt_tokens_details?.cached_tokens ?? u.cacheRead ?? 0;
  const result = {
    input: Math.max(0, input + (u.cacheWrite ?? 0) - (u.prompt_tokens === undefined ? 0 : cache)),
    output,
    cache,
  };
  if (Object.values(result).every((n) => Number.isSafeInteger(n) && n >= 0)) return result;
}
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
type Unit = { characters?: number; images?: number; seconds?: number; usage?: Usage };
type RequestCharge = Unit & {
  user: string;
  action: string;
  key: string;
  platform?: Platform;
  model?: string;
  guestIp?: string;
  replayable?: boolean;
};
type Quote = {
  rule: BillingAction;
  ratio: number;
  model?: ModelPrice;
  version: number;
  providerModel: string;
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
function price(q: Quote, u: Unit, reserving = false) {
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
  return { credits, cost, usd };
}
async function rateLimit(tx: Tx, key: string, max: number) {
  if (!max) return;
  if (
    !(await tx.$executeRaw`INSERT INTO billing_guest_limit(key,used,expires) VALUES(${key},1,now()+interval '2 days') ON CONFLICT(key) DO UPDATE SET used=billing_guest_limit.used+1 WHERE billing_guest_limit.used<${max}`)
  )
    throw new BillingError('guest_limit', '体验次数已用完，请登录', 403);
}
export async function guestCanGenerate(id: string, platform?: Platform) {
  if (!process.env.DATABASE_URL) return false;
  const { config } = await getConfig();
  if (!billingEnabled(config, platform)) return false;
  if (config.actions.some((a) => a.id === 'fiction.turn' && a.guest)) return true;
  const [paid] = await database.$queryRaw<
    unknown[]
  >`SELECT 1 FROM billing_purchase WHERE wallet=${id} AND amount>refunded LIMIT 1`;
  return !!paid || (await memberships(database, id)).length > 0;
}
export async function reserve(input: RequestCharge): Promise<Charge | undefined> {
  const { user, action, key } = input;
  if (!user || !process.env.DATABASE_URL) return;
  const { config: c, version } = await getConfig();
  const active = billingEnabled(c, input.platform);
  if (!active) return;
  const rule = c.actions.find((r) => r.id === action);
  if (!rule) throw new BillingError('action_missing', '计费项目未配置', 503, action);
  const result = await transact(async (tx) => {
    const profile = await lockWallet(tx, user);
    const [prior] = await tx.$queryRaw<
      Row[]
    >`SELECT id,state,action FROM billing_hold WHERE wallet=${user} AND key=${key}`;
    if (prior && prior.state !== 'released') {
      if (prior.action === action && prior.state === 'settled' && input.replayable) return 'replay';
      throw new BillingError('request_conflict', '本次操作已受理，请刷新后重试', 409, action);
    }
    const guest = user.startsWith('guest:');
    const plans = await memberships(tx, user);
    await welcome(tx, profile, c, active);
    if (!guest) await tasks(tx, profile, c, '', active);
    const wallet = await balance(tx, user);
    const [paid] = guest
      ? await tx.$queryRaw<
          unknown[]
        >`SELECT 1 FROM billing_purchase WHERE wallet=${user} AND amount>refunded LIMIT 1`
      : [];
    const freeGuest = guest && !plans.length && !paid;
    if (freeGuest && !rule.guest)
      throw new BillingError('login_required', '请登录后继续', 403, action);
    const benefit = plans[0]?.plan.benefits.find((b) => b.action === action);
    if (benefit?.access === 'deny' || (rule.memberOnly && !plans.length))
      throw new BillingError('membership_required', '此功能需要会员权益', 402, action);
    let ratio = rule.enabled ? 1 - (benefit?.discountPercent || 0) / 100 : 0;
    let quota = '';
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
      ratio,
      version,
      model: c.models.find((m) => m.model === input.model),
      providerModel: input.model || '',
    };
    const amount = price(q, input, true).credits;
    if (wallet.available < amount) {
      if (
        c.firstPurchaseSeconds &&
        (!c.firstPurchaseActions.length || c.firstPurchaseActions.includes(action)) &&
        !profile.first_offer
      )
        await tx.$executeRaw`UPDATE billing_wallet SET first_offer=now()+make_interval(secs=>${c.firstPurchaseSeconds}::float8) WHERE id=${user} AND NOT EXISTS(SELECT 1 FROM billing_purchase WHERE wallet=${user} AND amount>0)`;
      return 'short';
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
  });
  if (result === 'short')
    throw new BillingError('insufficient_credits', '积分不足，请补充后继续', 402, action);
  if (result === 'replay') return;
  return new Charge(result.id, input);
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
  async finish(ok: boolean, usage?: Usage, ended?: string, tx?: Tx, actual?: Unit) {
    clearInterval(this.timer);
    const run = async (db: Tx) => {
      const p = await lockWallet(db, this.input.user);
      const [row] = await db.$queryRaw<
        Row[]
      >`SELECT id,wallet,amount::float8,action,state,parts,quote FROM billing_hold WHERE id=${this.id} AND wallet=${p.id} FOR UPDATE`;
      if (!row || row.state !== 'open') return;
      const measured = price(row.quote, { ...this.input, ...actual, usage });
      const charged = ok ? Math.min(row.amount, measured.credits) : 0;
      const settlement = credits(db, false, row.parts);
      if (ok) await settlement.consume({ businessId: row.id, actualAmount: charged });
      else await settlement.unfreeze({ businessId: row.id });
      const usageRecord = {
        usage,
        measured,
        missingUsage: !usage && row.quote.rule.unit === 'token',
      };
      await db.$executeRaw`UPDATE billing_hold SET charged=${charged},state=${ok ? 'settled' : 'released'},usage=${JSON.stringify(usageRecord)}::jsonb WHERE id=${row.id}`;
      if (ok && row.action === 'fiction.turn') {
        const { config } = await getConfig(db);
        if (await progress(db, p.id, 'turn', this.input.key)) {
          await db.$executeRaw`UPDATE billing_wallet SET turns=turns+1 WHERE id=${p.id}`;
          p.turns++;
          await qualify(db, p, config);
        }
        if (ended) await progress(db, p.id, 'ending', ended);
      }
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
