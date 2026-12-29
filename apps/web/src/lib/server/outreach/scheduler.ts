import 'server-only';
import { createHash, randomUUID } from 'node:crypto';
import { database } from '@/prisma/database';
import { logException } from '@/logger';
import {
  defaultPreferences,
  type Campaign,
  type OutreachConfig,
  type Trigger,
  type NotificationPayload,
} from '@/api-client/outreach';
import { current, localize, OutreachError, type Tx } from './config';
import { day, local, matches, profiles, type Profile } from './audience';
import { dispatch } from './delivery';

type Context = { target?: string; title?: string; amount?: string; follow?: string; rule?: string };
type Job = {
  id: string;
  user_id: string;
  campaign_id: string;
  version: number;
  anchor: Date;
  due_at: Date;
  context: Context;
};
type Scan = {
  id: string;
  campaign_id: string | null;
  cursor_id: string;
  version: number;
  created_at: Date;
  context: Context;
};
type Fact = {
  id: string;
  user_id: string | null;
  kind: Trigger;
  created_at: Date;
  target_id: string;
  title: string;
  amount: string;
};
type Release = { config: OutreachConfig; version: number };
const hash = (...keys: unknown[]) =>
  createHash('sha256').update(JSON.stringify(keys)).digest('hex');
const active = (c: Campaign, t: number) =>
  c.enabled && (!c.startAt || Date.parse(c.startAt) <= t) && (!c.endAt || Date.parse(c.endAt) > t);
const timed: Trigger[] = [
  'daily',
  'scheduled',
  'inactive',
  'story_idle',
  'reading_reminder',
  'first_offer',
  'credits_expiring',
  'subscription_expiring',
];
function schedule(p: Profile, c: Campaign, now: number, recheck = false) {
  const { date, time } = local(p, now),
    window = c.days * day;
  const live = recheck || time >= c.localTime;
  switch (c.trigger) {
    case 'scheduled':
      return Date.parse(c.scheduledAt) <= now ? c.scheduledAt : null;
    case 'daily':
      return live ? date : null;
    case 'inactive':
      return live && now - p.last_seen.getTime() >= window ? p.last_seen.toISOString() : null;
    case 'story_idle':
      return live && p.last_story && now - p.last_story.getTime() >= window
        ? p.last_story.toISOString()
        : null;
    case 'reading_reminder':
      return live &&
        p.last_read &&
        local(p, p.last_read.getTime()).date !== date &&
        Math.round((Date.parse(date) - Date.parse(local(p, p.last_read.getTime()).date)) / day) >=
          c.days
        ? date
        : null;
    case 'first_offer':
      return live && !p.paid && now - p.registered.getTime() >= window ? 'first' : null;
    case 'credits_expiring':
      return live && p.credit_expiry && p.credit_expiry.getTime() - now <= window
        ? p.bucket + '@' + p.credit_expiry.toISOString()
        : null;
    case 'subscription_expiring':
      return live && p.expires && p.expires.getTime() > now && p.expires.getTime() - now <= window
        ? p.expires.toISOString()
        : null;
    default:
      return null;
  }
}
function plan(
  jobs: Job[],
  version: number,
  user: string,
  c: Campaign,
  anchor: Date,
  key: string,
  context: Context,
) {
  for (const delay of c.delays)
    jobs.push({
      id: hash(c.id, user, key, delay),
      user_id: user,
      campaign_id: c.id,
      version,
      anchor,
      context,
      due_at: new Date(anchor.getTime() + delay * 60000),
    });
}
async function insert(tx: Tx, jobs: Job[]) {
  if (jobs.length)
    await tx.$executeRaw`INSERT INTO outreach_job(id,user_id,campaign_id,version,anchor,due_at,context)
 SELECT j.* FROM jsonb_to_recordset(${JSON.stringify(jobs)}::jsonb) j(id text,user_id text,campaign_id text,version int,anchor timestamptz,due_at timestamptz,context jsonb)
 ON CONFLICT DO NOTHING`;
}
async function facts(tx: Tx, r: Release) {
  const rows = await tx.$queryRaw<
    Fact[]
  >`WITH batch AS (SELECT id FROM outreach_event WHERE NOT processed ORDER BY created_at,id LIMIT 500 FOR UPDATE SKIP LOCKED)
 UPDATE outreach_event e SET processed=true FROM batch WHERE e.id=batch.id RETURNING e.id,e.user_id,e.kind,e.created_at,e.target_id,e.title,e.amount::text`;
  const jobs: Job[] = [];
  for (const row of rows) {
    for (const c of r.config.campaigns) {
      if (!r.config.enabled || c.trigger !== row.kind || !active(c, row.created_at.getTime()))
        continue;
      const ctx = { target: row.target_id, title: row.title, amount: row.amount };
      if (row.user_id) plan(jobs, r.version, row.user_id, c, row.created_at, row.id, ctx);
      else
        await tx.$executeRaw`INSERT INTO outreach_scan(id,version,campaign_id,context) VALUES(${hash(c.id, row.id)},${r.version},${c.id},${JSON.stringify(ctx)}::jsonb) ON CONFLICT DO NOTHING`;
    }
  }
  await insert(tx, jobs);
}
export async function launch(tx: Tx, r: Release, id: string) {
  const c = r.config.campaigns.find((c) => c.id === id);
  if (
    !r.config.enabled ||
    !c ||
    !active(c, Date.now()) ||
    !['manual', 'update', 'offer'].includes(c.trigger)
  )
    throw new OutreachError('仅可发送已启用且处于有效期的手动活动');
  await tx.$executeRaw`INSERT INTO outreach_scan(id,version,campaign_id) VALUES(${randomUUID()},${r.version},${c.id})`;
}
async function scan(tx: Tx, r: Release) {
  const automatic = r.config.campaigns.filter(
    (c) => timed.includes(c.trigger) && active(c, Date.now()),
  );
  if (automatic.length && r.config.enabled)
    await tx.$executeRaw`INSERT INTO outreach_scan(id,version)
 SELECT ${'clock-' + Math.floor(Date.now() / 60000)},${r.version} WHERE NOT EXISTS(SELECT 1 FROM outreach_scan WHERE finished_at IS NULL AND campaign_id IS NULL)
 ON CONFLICT DO NOTHING`;
  const [s] = await tx.$queryRaw<
    Scan[]
  >`SELECT * FROM outreach_scan WHERE finished_at IS NULL ORDER BY created_at LIMIT 1 FOR UPDATE SKIP LOCKED`;
  if (!s) return;
  const campaigns = s.campaign_id
    ? r.config.campaigns.filter((c) => c.id === s.campaign_id && active(c, Date.now()))
    : automatic;
  const rows = r.config.enabled && campaigns.length ? await profiles(tx, s.cursor_id) : [];
  const jobs: Job[] = [];
  for (const p of rows)
    for (const c of campaigns) {
      if (!matches(p, c, s.created_at.getTime()) || p.registered > s.created_at) continue;
      const key = s.campaign_id ? s.id : schedule(p, c, s.created_at.getTime());
      if (!key) continue;
      const ctx = s.campaign_id ? s.context : { rule: key, amount: p.balance ?? '' };
      plan(jobs, r.version, p.user_id, c, s.created_at, key, ctx);
    }
  await insert(tx, jobs);
  await tx.$executeRaw`UPDATE outreach_scan SET cursor_id=${rows.at(-1)?.user_id || ''},finished_at=CASE WHEN ${rows.length < 300} THEN now() ELSE NULL END WHERE id=${s.id}`;
}

function variant(c: Campaign, p: Profile) {
  let slot =
    (parseInt(hash(c.id, p.user_id).slice(0, 8), 16) / 4294967296) *
    c.variants.reduce((n, v) => n + v.weight, 0);
  return c.variants.find((v) => (slot -= v.weight) < 0)!;
}
async function emit(tx: Tx, r: Release, c: Campaign, p: Profile, job: Job, test = false) {
  const v = variant(c, p);
  const { target } = v;
  const ctx = job.context;
  const targetId =
    v.targetId ||
    ctx.target ||
    (target === 'book' ? p.book_id : target === 'story' ? p.story_id : '') ||
    '';
  let title = ctx.title || '';
  if (!title && target === 'book' && targetId)
    title =
      (
        await tx.book.findUnique({
          where: { userId_id: { userId: p.user_id, id: targetId } },
          select: { title: true },
        })
      )?.title || '';
  const vars: Record<string, string> = {
    days: String(c.days),
    title,
    amount: String(ctx.amount || 0),
  };
  const render = (s: string) =>
    s.replace(/\{\{(title|amount|days)\}\}/g, (_, k: string) => vars[k]);
  const copy = localize(v.templates, p.locale),
    deliveryId = randomUUID();
  const payload: NotificationPayload & {
    pushCopies: Record<string, { title: string; body: string }>;
  } = {
    pushCopies: Object.fromEntries(
      Object.entries(v.templates).map(([locale, copy]) => [
        locale,
        { title: render(copy.title), body: render(copy.body) },
      ]),
    ),
    deliveryId,
    category: c.category,
    title: render(copy.title),
    body: render(copy.body),
    target,
    targetId,
    emailSubject: copy.emailSubject && render(copy.emailSubject),
    emailBody: copy.emailBody && render(copy.emailBody),
    ctaLabel: copy.ctaLabel && render(copy.ctaLabel),
  };
  const preferences = { ...defaultPreferences, ...p.preferences };
  const selected = c.channels.filter(
    (k) =>
      r.config.channels[k] &&
      preferences[k] &&
      (ctx.follow ? k === 'email' : !c.emailFollowupHours || k !== 'email'),
  );
  if (!selected.length || !preferences[c.category]) {
    if (test) throw new OutreachError('账号偏好或全局开关未开启所选渠道');
    return 'suppressed';
  }
  const done =
    await tx.$executeRaw`INSERT INTO outreach_delivery(id,user_id,campaign_id,version,variant,category,channels,strategy,payload,due_at,dedupe_key,is_test,locale,attribution_hours,priority)
 VALUES(${deliveryId},${p.user_id},${c.id},${r.version},${v.id},${c.category},${selected}::text[],${c.strategy},${JSON.stringify(payload)}::jsonb,now(),${job.id},${test},${p.locale},${r.config.attributionHours},${c.priority}) ON CONFLICT(dedupe_key) DO NOTHING`;
  if (
    done &&
    !test &&
    r.config.channels.email &&
    c.emailFollowupHours &&
    !ctx.follow &&
    c.channels.includes('email') &&
    preferences.email
  ) {
    await insert(tx, [
      {
        ...job,
        id: hash('follow', job.id),
        context: { ...ctx, follow: deliveryId },
        due_at: new Date(Date.now() + 3600000 * c.emailFollowupHours),
      },
    ]);
  }
  return 'enqueued';
}
export async function preview(tx: Tx, r: Release, c: Campaign, user: string) {
  const [p] = await profiles(tx, '', [user]);
  if (!p || !r.config.enabled) throw new OutreachError('用户不存在或推送总开关已关闭');
  await emit(
    tx,
    r,
    c,
    p,
    {
      id: randomUUID(),
      campaign_id: c.id,
      version: r.version,
      user_id: user,
      anchor: new Date(),
      due_at: new Date(),
      context: {},
    },
    true,
  );
}
function minutes(time: string) {
  const [h, m] = time.split(':').map(Number);
  return h * 60 + m;
}
async function run(tx: Tx, r: Release, c: Campaign, p: Profile, j: Job) {
  const now = Date.now();
  if (!active(c, now) || !matches(p, c, now)) return 'ineligible';
  if (j.context.rule && !j.context.follow) {
    // A delay or a quiet window can cross midnight. Preserve the scheduled occurrence
    // while checking whether its underlying condition has since changed.
    if (c.trigger === 'reading_reminder') {
      if (p.last_read && p.last_read > j.anchor) return 'cancelled';
    } else if (c.trigger !== 'daily' && schedule(p, c, now, true) !== j.context.rule)
      return 'stale';
  }
  const cfg = r.config;
  if (c.cancelEvents.length) {
    const [cancel] =
      (await tx.$queryRaw`SELECT 1 FROM outreach_event WHERE user_id=${p.user_id} AND kind=ANY(${c.cancelEvents}::text[]) AND created_at>${j.anchor} LIMIT 1`) as unknown[];
    if (cancel) return 'cancelled';
  }
  if (j.context.follow) {
    const [parent] = await tx.$queryRaw<
      { opened_at: Date | null; deleted_at: Date | null; emailed: boolean }[]
    >`SELECT opened_at,deleted_at,EXISTS(SELECT 1 FROM outreach_attempt WHERE delivery_id=d.id AND channel='email' AND status='sent') emailed FROM outreach_delivery d WHERE id=${j.context.follow} AND user_id=${p.user_id}`;
    if (
      !parent ||
      parent.opened_at ||
      parent.deleted_at ||
      parent.emailed ||
      p.last_seen > j.anchor
    )
      return 'cancelled';
  }
  if (c.priority !== 'p0') {
    const clock = minutes(local(p, now).time),
      start = minutes(c.priority === 'p1' ? cfg.policy.p1QuietStart : cfg.quietStart),
      end = minutes(c.priority === 'p1' ? cfg.policy.p1QuietEnd : cfg.quietEnd);
    if (
      start < end ? clock >= start && clock < end : start !== end && (clock >= start || clock < end)
    ) {
      await tx.$executeRaw`UPDATE outreach_job SET due_at=now()+${(1440 + end - clock) % 1440}*interval '1 minute' WHERE id=${j.id}`;
      return null;
    }
  }
  if (c.priority === 'p0') return emit(tx, r, c, p, j);
  const policy = cfg.policy;
  const cooldown = Math.max(c.cooldownHours, c.priority === 'p1' ? policy.p1CooldownHours : 0);
  // Count each accepted channel once per message. Reserve pending sends in this
  // account's serialized batch, then release the slot on skip or permanent failure.
  const [cap] = await tx.$queryRaw<
    {
      daily: number;
      weekly: number;
      emails: number;
      ignored: number;
      cool: boolean;
      previous: string | null;
      last_push: Date | null;
    }[]
  >`WITH history AS (
    SELECT d.campaign_id,d.priority,d.created_at,d.opened_at,
     coalesce(a.pushed,false) pushed,coalesce(a.mailed,false) mailed,
     d.status IN ('queued','sending') AND 'push'=ANY(d.channels) AS pending_push,
     d.status IN ('queued','sending') AND 'email'=ANY(d.channels) AS pending_email
    FROM outreach_delivery d
    LEFT JOIN LATERAL (
     SELECT bool_or(channel='push' AND status='sent') pushed,bool_or(channel='email' AND status='sent') mailed
     FROM outreach_attempt t WHERE t.delivery_id=d.id
    ) a ON true
    WHERE d.user_id=${p.user_id} AND NOT d.is_test AND d.status NOT IN ('skipped','failed','cancelled')
  ), activity AS (
    SELECT greatest(${p.last_seen}::timestamptz,max(opened_at)) AS last_active FROM history
  ), regular AS (
    SELECT * FROM history WHERE priority='p2'
  ), ignored AS (
    SELECT created_at,lag(created_at) OVER(ORDER BY created_at) prev FROM regular
    WHERE pushed AND created_at>(SELECT last_active FROM activity)
  )
  SELECT
   (SELECT count(*)::int FROM regular WHERE (pushed OR pending_push) AND created_at>now()-interval '24 hours') daily,
   (SELECT count(*)::int FROM regular WHERE (pushed OR pending_push) AND created_at>now()-interval '7 days') weekly,
   (SELECT count(*)::int FROM regular WHERE (mailed OR pending_email) AND created_at>now()-interval '7 days') emails,
   (SELECT count(*)::int FROM ignored WHERE created_at>=coalesce(
    (SELECT max(created_at) FROM ignored WHERE ${policy.pauseDays}>0 AND created_at-prev>=${policy.pauseDays}*interval '1 day'),'-infinity'::timestamptz)) ignored,
   EXISTS (SELECT 1 FROM history WHERE campaign_id=${c.id} AND created_at>now()-${cooldown}*interval '1 hour') cool,
   (SELECT campaign_id FROM regular ORDER BY created_at DESC LIMIT 1) previous,
   (SELECT max(created_at) FROM ignored) last_push`;
  if (!j.context.follow && cooldown && cap.cool) return 'cooldown';
  if (c.priority === 'p1') return emit(tx, r, c, p, j);
  if (
    !j.context.follow &&
    policy.noRepeat &&
    cap.previous === c.id &&
    c.trigger !== 'daily' &&
    c.trigger !== 'reading_reminder'
  )
    return 'repeated';
  const weekly = now - p.registered.getTime() < 7 * day ? policy.firstWeekLimit : cfg.weeklyLimit;
  const sinceLastPush = cap.last_push ? (now - cap.last_push.getTime()) / day : Infinity;
  const slow = policy.slowAfter > 0 && cap.ignored >= policy.slowAfter && sinceLastPush < 7;
  const paused =
    policy.pauseAfter > 0 && cap.ignored >= policy.pauseAfter && sinceLastPush < policy.pauseDays;
  const push = !(
    slow ||
    paused ||
    (cfg.dailyLimit && cap.daily >= cfg.dailyLimit) ||
    (weekly && cap.weekly >= weekly)
  );
  const mail = !policy.weeklyEmailLimit || cap.emails < policy.weeklyEmailLimit;
  const channels = c.channels.filter((k) => (k === 'push' ? push : k === 'email' ? mail : true));
  return channels.length ? emit(tx, r, { ...c, channels }, p, j) : 'capped';
}
async function due(tx: Tx, r: Release) {
  const rows = await tx.$queryRaw<
    Job[]
  >`SELECT * FROM outreach_job WHERE state='pending' AND due_at<=now() ORDER BY due_at,id LIMIT 80 FOR UPDATE SKIP LOCKED`;
  const users = new Map(
    (
      await profiles(
        tx,
        '',
        rows.map((row) => row.user_id),
      )
    ).map((p) => [p.user_id, p]),
  );
  const campaigns = new Map(r.config.campaigns.map((c) => [c.id, c]));
  rows.sort((a, b) =>
    (campaigns.get(a.campaign_id)?.priority || '').localeCompare(
      campaigns.get(b.campaign_id)?.priority || '',
    ),
  );
  for (const row of rows) {
    const c = campaigns.get(row.campaign_id),
      p = users.get(row.user_id);
    const state = c && p && r.config.enabled ? await run(tx, r, c, p, row) : 'cancelled';
    if (state) await tx.$executeRaw`UPDATE outreach_job SET state=${state} WHERE id=${row.id}`;
  }
}
let started = false;
export function startOutreachWorker() {
  if (started) return;
  started = true;
  async function tick() {
    try {
      const r = await database.$transaction(
        async (tx) => {
          const [lock] = await tx.$queryRaw<
            { ok: boolean }[]
          >`SELECT pg_try_advisory_xact_lock(19001223, 1) ok`;
          const r = await current(tx);
          if (lock.ok) {
            await facts(tx, r);
            await scan(tx, r);
            await due(tx, r);
          }
          return r;
        },
        { timeout: 30000 },
      );
      await dispatch(r.config);
    } catch (error) {
      logException('outreach.worker', error, {});
    } finally {
      setTimeout(tick, 15000).unref();
    }
  }
  void tick();
}
