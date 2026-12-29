import 'server-only';
import { openOrder } from './orders';
import { createHash } from 'node:crypto';
import {
  billingEnabled,
  type Audience,
  type BillingConfig,
  type Limit,
  type Offer,
  type Platform,
  type Trigger,
  type Variant,
} from '@/api-client/billing';
import { BillingError, text } from './config';
import { balance, membership, memberships, type Locked, type Tx } from './ledger';

export type Client = {
  platform: Platform;
  build: number;
  country: string;
  trigger: Trigger;
  action: string;
};
export const day = 86400000;
type Sale = { sku: string; campaign: string; bonus: number; at: Date };
const inRange = (build: number, obj: { minBuild: number; maxBuild: number }) =>
  obj.minBuild <= build && (!obj.maxBuild || obj.maxBuild >= build);
function group(wallet: string, key: string, variants: Variant[]) {
  const total = variants.reduce((sum, v) => sum + v.weight, 0);
  const bucket =
    createHash('sha256')
      .update(JSON.stringify([wallet, key]))
      .digest()
      .readUInt32BE() / 0x100000000;
  let n = bucket * total;
  for (const v of variants) if ((n -= v.weight) < 0) return v;
  return variants[0];
}
export async function catalog(
  tx: Tx,
  p: Locked,
  config: BillingConfig,
  client: Client,
  includePending = false,
) {
  const { id } = p;
  const wallet = await balance(tx, id),
    member = await membership(tx, id);
  const sales = await tx.$queryRaw<
    Sale[]
  >`SELECT sku,campaign,bonus::float8,at FROM billing_purchase WHERE wallet=${id} AND amount>0`;
  const pending = includePending
    ? await tx.$queryRaw<
        Sale[]
      >`SELECT sku,offer->>'campaign' campaign,(offer->>'bonus')::float8 bonus,at FROM billing_order WHERE wallet=${id} AND status='PENDING' AND expires>now()`
    : [];
  const all = [...sales, ...pending];
  const now = Date.now();
  const matches = ({
    enabled,
    startsAt,
    endsAt,
    audience: a,
  }: {
    enabled: boolean;
    startsAt: string;
    endsAt: string;
    audience: Audience;
  }) => {
    if (
      !enabled ||
      (startsAt && Date.parse(startsAt) > now) ||
      (endsAt && Date.parse(endsAt) <= now)
    )
      return false;
    if (
      !inRange(client.build, a) ||
      (a.platforms.length && !a.platforms.includes(client.platform)) ||
      (a.countries.length && !a.countries.includes(client.country)) ||
      (a.tags.length && !a.tags.some((t) => p.tags.includes(t)))
    )
      return false;
    const recent = now - p.created.getTime() < a.newDays * day;
    return {
      new: recent,
      returning: !recent,
      member: !!member,
      nonmember: !member,
      paid: sales.length > 0,
      unpaid: sales.length === 0,
      all: true,
    }[a.customer];
  };
  const eligible = (limit: Limit, history: Sale[]) => {
    if (
      limit.firstPurchase &&
      (all.length > 0 ||
        (config.firstPurchaseSeconds && (!p.first_offer || p.first_offer.getTime() <= now)))
    )
      return false;
    return (
      !limit.times ||
      history.filter((r) => !limit.days || r.at.getTime() > now - limit.days * day).length <
        limit.times
    );
  };
  const active = billingEnabled(config, client.platform);
  const wall = active
    ? config.walls.find(
        (w) =>
          matches(w) &&
          w.triggers.includes(client.trigger) &&
          (!w.actions.length || w.actions.includes(client.action)) &&
          (client.trigger !== 'low' || wallet.available <= w.threshold),
      )
    : undefined;
  const variant = wall ? group(id, wall.id, wall.variants) : null;
  const campaigns = active ? config.campaigns.filter(matches) : [];
  const exclusive = new Set(config.campaigns.flatMap((c) => c.skus));
  const offers: Offer[] = [];
  if (active)
    for (const item of config.products) {
      const { mappings, bonusLimit, ...base } = item;
      const mapping = mappings.find(
        (m) => m.enabled && m.platform === client.platform && inRange(client.build, m),
      );
      if (!mapping || !base.enabled || (variant?.skus.length && !variant.skus.includes(base.sku)))
        continue;
      const bought = all.filter((x) => x.sku === base.sku);
      if (!eligible(base.limit, bought)) continue;
      const deal = campaigns.find(
        (c) =>
          c.skus.includes(item.sku) &&
          eligible(
            c.limit,
            all.filter((x) => x.campaign === c.id),
          ),
      );
      if (!deal && exclusive.has(base.sku)) continue;
      const first = base.limit.firstPurchase || deal?.limit.firstPurchase;
      const expires = [
        deal?.endsAt ? Date.parse(deal.endsAt) : Infinity,
        first && config.firstPurchaseSeconds && p.first_offer ? p.first_offer.getTime() : Infinity,
        wall?.endsAt ? Date.parse(wall.endsAt) : Infinity,
      ];
      const until = Math.min(...expires);
      const bonus =
        (eligible(
          bonusLimit,
          bought.filter((x) => x.bonus > 0),
        )
          ? base.bonus
          : 0) + (deal ? deal.bonus + Math.floor((item.credits * deal.bonusPercent) / 100) : 0);
      offers.push({
        ...base,
        mapping,
        bonus,
        limit: { ...base.limit, firstPurchase: !!first },
        label: deal?.label || text('', ''),
        campaign: deal?.id || '',
        expiresAt: Number.isFinite(until) ? new Date(until).toISOString() : '',
      });
    }
  if (variant?.skus.length)
    offers.sort((a, b) => variant.skus.indexOf(a.sku) - variant.skus.indexOf(b.sku));
  const shown = variant?.maxItems ? offers.slice(0, variant.maxItems) : offers;
  return { wallet, member, offers: shown, wall: variant, wallId: wall?.id || '' };
}

export async function quote(
  tx: Tx,
  p: Locked,
  c: BillingConfig,
  version: number,
  client: Client,
  sku: string,
  key: string,
) {
  if (!billingEnabled(c, client.platform)) throw new BillingError('disabled', '支付未开启', 403);
  const [prior] = await tx.$queryRaw<
    {
      offer: Offer;
      version: number;
      expires: Date;
      status: string;
      type: 'NEW_PURCHASE' | 'UPGRADE' | 'DOWNGRADE';
      wall: string;
      variant: string;
    }[]
  >`SELECT * FROM billing_order WHERE wallet=${p.id} AND key=${key}`;
  if (prior) {
    if (
      prior.status !== 'PENDING' ||
      prior.expires <= new Date() ||
      prior.version !== version ||
      prior.offer.sku !== sku ||
      prior.offer.mapping.platform !== client.platform
    )
      throw new BillingError('expired', '订单已变更，请刷新', 409);
    return openOrder(tx, p.id, prior.offer, prior.type, {
      version,
      wall: prior.wall,
      variant: prior.variant,
      key,
      platform: client.platform,
    });
  }
  const { offers, wallId, wall } = await catalog(tx, p, c, client, true);
  const offer = offers.find((o) => o.sku === sku);
  if (!offer) throw new BillingError('unavailable', '报价已失效或已有限购订单，请刷新商品', 409);
  let type: 'NEW_PURCHASE' | 'UPGRADE' | 'DOWNGRADE' = 'NEW_PURCHASE';
  if (offer.kind === 'subscription') {
    const [pending] = await tx.$queryRaw<
      unknown[]
    >`SELECT 1 FROM billing_order WHERE wallet=${p.id} AND status='PENDING' AND expires>now() AND offer->>'kind'='subscription' LIMIT 1`;
    if (pending)
      throw new BillingError('pending_subscription', '已有待确认的订阅，请完成后再试', 409);
    for (const sub of await memberships(tx, p.id)) {
      if (sub.platform === 'admin') continue;
      const member = { ...sub.plan, platform: sub.platform };
      type = member.rank < offer.rank ? 'UPGRADE' : 'DOWNGRADE';
      if (
        member.platform !== client.platform ||
        client.platform === 'web' ||
        !member.group ||
        member.group !== offer.group ||
        member.period !== offer.period ||
        member.rank === offer.rank ||
        (member.changeTo && !member.changeTo.includes(sku))
      )
        throw new BillingError('managed_elsewhere', '请在原购买渠道管理订阅', 409);
    }
  }
  return openOrder(tx, p.id, offer, type, {
    version,
    wall: wallId,
    variant: wall?.id || '',
    key,
    platform: client.platform,
  });
}
