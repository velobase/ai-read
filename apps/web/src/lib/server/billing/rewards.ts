import 'server-only';
import { randomUUID } from 'node:crypto';
import type { BillingConfig, TaskView } from '@/api-client/billing';
import { BillingError } from './config';
import { day } from './catalog';
import { buckets, move, progress, type Locked, type Tx } from './ledger';

export const dateKey = (now: Date) => now.toISOString().slice(0, 10);
export async function exchange(tx: Tx, id: string, key: string) {
  let total = 0;
  for (const b of await buckets(tx, id))
    if (b.kind === 'reward') {
      await move(tx, id, b.id, -b.amount, 'exchange', 'reward', key);
      total += b.amount;
    }
  if (!total) throw new BillingError('no_rewards', '暂无可兑换积分');
  await move(tx, id, 'permanent', total, 'exchange', 'reward', key);
}
export async function invite(tx: Tx, p: Locked, c: BillingConfig, code: string) {
  const [r] = await tx.$queryRaw<
    { id: string }[]
  >`SELECT id FROM billing_wallet WHERE invite=${code.toLowerCase()} AND owner IS NOT NULL AND created<=${p.created}`;
  if (
    !r ||
    r.id === p.id ||
    p.invited_by ||
    (c.inviteHours && Date.now() - p.created.getTime() > c.inviteHours * 3600000)
  )
    throw new BillingError('invalid_invite', '邀请码无效、已使用或已过期');
  await tx.$executeRaw`UPDATE billing_wallet SET invited_by=${r.id} WHERE id=${p.id}`;
  await progress(tx, p.id, 'invite_join', r.id);
  await progress(tx, r.id, 'friend_join', p.id);
  p.invited_by = r.id;
  await qualify(tx, p, c);
}
export async function qualify(tx: Tx, p: Locked, c: BillingConfig) {
  if (
    p.invited_by &&
    !p.qualified &&
    p.turns >= c.inviteTurns &&
    (!c.inviteDays || Date.now() - p.created.getTime() < c.inviteDays * day)
  ) {
    await tx.$executeRaw`UPDATE billing_wallet SET qualified=true WHERE id=${p.id}`;
    await progress(tx, p.id, 'invite_qualified', p.invited_by);
    await progress(tx, p.invited_by, 'friend_qualified', p.id);
  }
}
// Only a server-verified reuse of a shared illustration may call this. Clients cannot post task progress.
export async function imageReward(
  tx: Tx,
  id: string,
  image: string,
  reader: string,
  c: BillingConfig,
) {
  if (reader === id) return;
  const [stats] = await tx.$queryRaw<
    { image: number; month: number }[]
  >`SELECT count(*) FILTER(WHERE split_part(subject,'/',1)=${image})::int image,count(*) FILTER(WHERE at>=date_trunc('month',now() AT TIME ZONE 'UTC') AT TIME ZONE 'UTC')::int month FROM billing_progress WHERE wallet=${id} AND event='image_shared'`;
  if (
    (c.rewardImageCap && stats.image >= c.rewardImageCap) ||
    (c.rewardMonthlyCap && stats.month >= c.rewardMonthlyCap)
  )
    return;
  await progress(tx, id, 'image_shared', image + '/' + reader);
}
export async function tasks(tx: Tx, p: Locked, c: BillingConfig, claim = '', enabled = c.enabled) {
  const list: TaskView[] = [];
  if (p.id.startsWith('guest:') || !enabled) return list;
  const now = new Date(),
    today = dateKey(now);
  await progress(tx, p.id, 'checkin', today);
  let paid = false;
  for (const t of c.tasks) {
    if (!t.enabled) continue;
    const daily = t.repeat === 'daily';
    const from = daily ? new Date(today) : new Date(0);
    const capFrom = t.days ? new Date(+now - day * t.days) : new Date(0);
    const [flags] = await tx.$queryRaw<
      { taken: number; done: boolean }[]
    >`SELECT count(*) FILTER(WHERE at>=${capFrom})::int taken, coalesce(bool_or(subject=${daily ? today : 'once'}),false) done FROM billing_claim WHERE wallet=${p.id} AND task=${t.id}`;
    const cap = t.limit ? Math.max(0, t.limit - flags.taken) : 2147483647;
    const each = t.repeat === 'each';
    const candidates = await tx.$queryRaw<
      { at: Date; subject: string }[]
    >`SELECT at,subject FROM billing_progress pr WHERE wallet=${p.id} AND event=${t.event} AND at>=${from}
  AND (NOT ${each} OR NOT EXISTS(SELECT 1 FROM billing_claim cl WHERE cl.wallet=pr.wallet AND cl.task=${t.id} AND cl.subject=pr.subject))
  ORDER BY at,subject LIMIT ${each ? cap : t.goal}`;
    const count = candidates.length;
    const qualified = each
      ? candidates
      : flags.done || count < t.goal || !cap
        ? []
        : [{ at: candidates[t.goal - 1].at, subject: daily ? today : 'once' }];
    const available = qualified.filter((x) => +x.at + t.waitHours * 3600000 <= +now);
    let claimable = available.length * t.credits;
    if (t.auto || claim === t.id) {
      for (const row of available) {
        if (
          !(await tx.$executeRaw`INSERT INTO billing_claim(wallet,task,subject) VALUES(${p.id},${t.id},${row.subject}) ON CONFLICT DO NOTHING`)
        )
          continue;
        const reward = t.event === 'image_shared';
        const days = t.expiresDays || (reward ? c.rewardExpiryDays : 0);
        const bucket = reward
          ? 'reward:' + randomUUID()
          : days
            ? 'limited:' + randomUUID()
            : 'permanent';
        await move(
          tx,
          p.id,
          bucket,
          t.credits,
          'reward',
          t.id,
          row.subject,
          days ? new Date(+now + day * days) : null,
        );
        if (claim === t.id) paid = true;
      }
      claimable = 0;
    }
    const waiting = qualified[available.length];
    list.push({
      id: t.id,
      event: t.event,
      name: t.name,
      description: t.description,
      goal: t.goal,
      credits: t.credits,
      expiresDays: t.expiresDays,
      progress: count,
      claimable,
      readyAt: waiting ? new Date(+waiting.at + t.waitHours * 3600000).toISOString() : '',
    });
  }
  if (claim && !paid) throw new BillingError('not_claimable', '暂无可领取的任务奖励', 409);
  return list;
}
export async function mergeGuest(tx: Tx, from: Locked, to: Locked) {
  if (!from.id.startsWith('guest:') || to.id.startsWith('guest:'))
    throw new BillingError('invalid_guest', '无效的账号', 403);
  // A shared store account must never take ownership of a device's guest purchases.
  if (
    await tx.account.findFirst({
      where: { userId: to.id, type: 'store-review' },
      select: { id: true },
    })
  )
    throw new BillingError('invalid_guest', '请使用个人账号合并游客订单', 403);
  const [blocked] =
    (await tx.$queryRaw`SELECT 1 FROM billing_hold WHERE wallet=${from.id} AND state='open' LIMIT 1`) as unknown[];
  if (blocked) throw new BillingError('guest_busy', '请在当前任务完成后合并', 409);
  // Never roll one signup grant through many new guest identities.
  const [purchases] =
    (await tx.$queryRaw`SELECT 1 FROM billing_purchase WHERE wallet=${from.id} AND amount>0 LIMIT 1`) as unknown[];
  if (!purchases) throw new BillingError('no_purchase', '尚未同步游客订单', 409);
  for (const b of await buckets(tx, from.id)) {
    const skip = b.id === 'permanent:guest-welcome' ? b.amount : 0;
    await move(tx, from.id, b.id, -b.amount, 'transfer', 'link', to.id);
    if (b.amount > skip)
      await move(tx, to.id, b.id, b.amount - skip, 'transfer', 'link', from.id, b.expires);
  }
  await tx.$executeRaw`UPDATE billing_ledger SET wallet=${to.id} WHERE wallet=${from.id}`;
  await tx.$executeRaw`UPDATE billing_subscription SET wallet=${to.id} WHERE wallet=${from.id}`;
  await tx.$executeRaw`UPDATE billing_purchase SET wallet=${to.id} WHERE wallet=${from.id}`;
  await tx.$executeRaw`UPDATE billing_event SET wallet=${to.id} WHERE wallet=${from.id}`;
  await tx.$executeRaw`UPDATE billing_order SET wallet=${to.id},key=${from.id}||':'||key WHERE wallet=${from.id}`;
  await tx.$executeRaw`UPDATE billing_payment SET wallet=${to.id} WHERE wallet=${from.id}`;
  await tx.$executeRaw`UPDATE billing_identity SET wallet=${to.id} WHERE wallet=${from.id}`;
  await tx.$executeRaw`UPDATE billing_hold SET wallet=${to.id},key=${from.id}||':'||key WHERE wallet=${from.id}`;
  await tx.$executeRaw`DELETE FROM billing_wallet WHERE id=${from.id}`;
}
