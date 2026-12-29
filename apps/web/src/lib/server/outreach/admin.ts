import { z } from 'zod';
import { database } from '@/prisma/database';
import { Prisma } from '@/prisma/generated/client';
import {
  defaultPreferences,
  channels,
  type AdminOutreachSnapshot,
  type OutreachConfig,
} from '@/api-client/outreach';
import { current, initial, configSchema, campaignSchema, OutreachError } from './config';
import { launch, preview } from './scheduler';
import { profiles, matches } from './audience';

const request = z.object({
  op: z.enum(['snapshot', 'publish', 'rollback', 'estimate', 'test', 'launch', 'validate']),
  version: z.number().int().nonnegative().optional(),
  restoreVersion: z.number().int().nonnegative().optional(),
  config: configSchema.optional(),
  reason: z.string().trim().min(1).optional(),
  campaign: campaignSchema.optional(),
  campaignId: z.string().optional(),
  userId: z.string().optional(),
  channel: z.enum(channels).optional(),
  from: z.coerce.date().optional(),
  to: z.coerce.date().optional(),
  locale: z.string().optional(),
});
async function report(q: z.infer<typeof request>) {
  const filter = Prisma.sql`
 (${q.channel ?? null}::text IS NULL OR ${q.channel ?? null}::text=ANY(d.channels))
 AND (${q.locale ?? null}::text IS NULL OR d.locale=${q.locale ?? null})
 AND (${q.from ?? null}::timestamptz IS NULL OR d.created_at>=${q.from ?? null}::timestamptz)
 AND (${q.to ?? null}::timestamptz IS NULL OR d.created_at<${q.to ?? null}::timestamptz)`;
  const [history, records, stats] = await Promise.all([
    database.$queryRaw<
      AdminOutreachSnapshot['history']
    >`SELECT version,actor,reason,created_at AS "createdAt" FROM outreach_config ORDER BY version DESC`,
    database.$queryRaw<AdminOutreachSnapshot['records']>(Prisma.sql`
 SELECT d.id,d.user_id AS "userId",d.campaign_id AS "campaignId",d.variant,d.status,d.channels,d.created_at AS "createdAt",
 d.sent_at AS "sentAt",d.delivered_at AS "deliveredAt",d.opened_at AS "openedAt",d.is_test AS "isTest",d.opened_channel AS "openedChannel",
 coalesce((SELECT jsonb_agg(jsonb_build_object('channel',t.channel,'provider',t.provider,'status',t.status,
  'tries',t.attempts,'error',t.last_error,'receiptAt',t.receipt_at,'deliveredAt',t.delivered_at) ORDER BY t.created_at)
 FROM outreach_attempt t WHERE t.delivery_id=d.id),'[]'::jsonb) attempts
 FROM outreach_delivery d WHERE ${filter} ORDER BY d.created_at DESC LIMIT 200`),
    database.$queryRaw<AdminOutreachSnapshot['stats']>(Prisma.sql`
 WITH selected AS (
   SELECT d.*,a.sent,a.delivered,a.failed FROM outreach_delivery d
   LEFT JOIN LATERAL (SELECT bool_or(t.sent_at IS NOT NULL) sent,bool_or(t.delivered_at IS NOT NULL) delivered,bool_or(t.status='failed') failed
    FROM outreach_attempt t WHERE t.delivery_id=d.id AND t.channel=${q.channel ?? null}) a ON true
   WHERE NOT d.is_test AND ${filter}
 ), attributed AS (
   SELECT d.id,bool_or(e.kind='read') AS reading,bool_or(e.kind='story') story,
    bool_or(e.kind='purchase') purchase,bool_or(e.kind IN ('subscription','renewal')) subscription
   FROM selected d JOIN outreach_event e ON e.user_id=d.user_id AND e.kind IN ('read','story','purchase','subscription','renewal')
    AND e.created_at>=d.opened_at AND e.created_at<d.opened_at+d.attribution_hours*interval '1 hour'
   WHERE NOT EXISTS (SELECT FROM outreach_delivery newer WHERE newer.user_id=d.user_id AND NOT newer.is_test AND newer.opened_at<=e.created_at
     AND (newer.opened_at,newer.id)>(d.opened_at,d.id)) GROUP BY d.id
 )
 SELECT campaign_id AS "campaignId",variant,count(*)::int AS queued,
 count(*) FILTER(WHERE CASE WHEN ${!!q.channel} THEN d.sent ELSE sent_at IS NOT NULL END)::int AS sent,
 count(*) FILTER(WHERE CASE WHEN ${!!q.channel} THEN d.delivered ELSE delivered_at IS NOT NULL END)::int AS delivered,
 count(*) FILTER(WHERE opened_at IS NOT NULL AND (${!q.channel} OR d.opened_channel=${q.channel ?? null}))::int AS opened,
 count(*) FILTER(WHERE CASE WHEN ${!!q.channel} THEN d.failed AND NOT d.sent ELSE status='failed' END)::int AS failed,
 count(*) FILTER(WHERE (CASE WHEN ${!!q.channel} THEN d.delivered ELSE delivered_at IS NOT NULL END) AND EXISTS(SELECT 1 FROM outreach_event v WHERE v.user_id=d.user_id AND v.created_at>=d.delivered_at AND v.created_at<d.delivered_at+interval '24 hours' AND v.kind IN ('visit','read','story','login')))::int AS returned,
 count(*) FILTER(WHERE d.unsubscribed_at IS NOT NULL AND ${!q.channel || q.channel === 'email'})::int AS unsubscribed,
 count(*) FILTER(WHERE d.bounced_at IS NOT NULL AND ${!q.channel || q.channel === 'email'})::int AS bounced,
 count(*) FILTER(WHERE d.complained_at IS NOT NULL AND ${!q.channel || q.channel === 'email'})::int AS complained,
 count(*) FILTER(WHERE d.clicked_at IS NOT NULL AND ${!q.channel || q.channel === 'email'})::int AS clicked,
 count(*) FILTER(WHERE a.reading)::int AS "read",count(*) FILTER(WHERE a.story)::int AS story,
 count(*) FILTER(WHERE a.purchase)::int AS purchase,count(*) FILTER(WHERE a.subscription)::int AS subscription
 FROM selected d LEFT JOIN attributed a ON d.id=a.id AND (${!q.channel} OR d.opened_channel=${q.channel ?? null})
 GROUP BY campaign_id,variant ORDER BY campaign_id,variant`),
  ]);
  const e = process.env;
  const readiness = {
    web: !!(e.WEB_PUSH_PUBLIC_KEY && e.WEB_PUSH_PRIVATE_KEY && e.WEB_PUSH_SUBJECT),
    android: !!e.FCM_PROJECT_ID,
    ios: e.OUTREACH_IOS_CONFIGURED === '1',
    email: !!(e.OUTREACH_EMAIL_FROM && e.RESEND_API_KEY && e.RESEND_WEBHOOK_SECRET),
  };
  return { history, records, stats, readiness };
}
export async function admin(actor: string, raw: unknown): Promise<AdminOutreachSnapshot> {
  const q = request.parse(raw);
  let reachable: AdminOutreachSnapshot['reachable'];
  let estimate: number | undefined;
  if (q.op === 'estimate') {
    const campaign = campaignSchema.parse(q.campaign);
    reachable = { push: 0, email: 0, inbox: 0 };
    const { config } = await current();
    let after = '',
      count = 0;
    const now = Date.now();
    for (;;) {
      const page = await profiles(database, after);
      for (const p of page) {
        if (!matches(p, campaign, now)) continue;
        count++;
        const pref = { ...defaultPreferences, ...p.preferences };
        const a = campaign.audience;
        for (const ch of campaign.channels) {
          if (!config.enabled || !config.channels[ch] || !pref[ch]) continue;
          if (
            ch === 'email' &&
            (!p.verified || !process.env.RESEND_API_KEY || !process.env.OUTREACH_EMAIL_FROM)
          )
            continue;
          if (
            ch === 'push' &&
            !p.devices.some(
              (e) =>
                config.platforms[e.platform] &&
                (!a.platforms.length || a.platforms.includes(e.platform)) &&
                (!a.locales.length ||
                  a.locales.some((l) =>
                    (e.locale.toLowerCase() + '-').startsWith(l.toLowerCase() + '-'),
                  )),
            )
          )
            continue;
          reachable[ch]++;
        }
      }
      if (page.length < 300) break;
      after = page.at(-1)!.user_id;
    }
    estimate = count;
  } else if (q.op === 'validate') configSchema.parse(q.config);
  else if (q.op !== 'snapshot') {
    await database.$transaction(async (tx) => {
      await tx.$executeRaw`LOCK TABLE outreach_config IN SHARE ROW EXCLUSIVE MODE`;
      const r = await current(tx);
      if (r.version !== q.version) throw new OutreachError('配置已被更新，请刷新后重试', 409);
      if (q.op === 'test')
        return preview(tx, r, campaignSchema.parse(q.campaign), q.userId || actor);
      if (q.op === 'launch') return launch(tx, r, q.campaignId || '');
      if (!q.reason) throw new OutreachError('请填写变更说明');
      let config: OutreachConfig | undefined = q.config;
      if (q.op === 'rollback') {
        const version = z.number().int().nonnegative().parse(q.restoreVersion);
        const [row] = await tx.$queryRaw<
          { config: OutreachConfig }[]
        >`SELECT config FROM outreach_config WHERE version=${version}`;
        config = version === 0 ? initial : row?.config;
      }
      const checked = configSchema.parse(config);
      if (
        checked.channels.email &&
        !(
          process.env.OUTREACH_EMAIL_FROM &&
          process.env.RESEND_API_KEY &&
          process.env.RESEND_WEBHOOK_SECRET
        )
      )
        throw new OutreachError('请先配置发件邮箱、邮件服务和邮件回执凭据');
      if (!r.version)
        await tx.$executeRaw`INSERT INTO outreach_config(version,actor,reason,config) VALUES(0,'system','初始配置',${JSON.stringify(initial)}::jsonb)`;
      await tx.$executeRaw`INSERT INTO outreach_config(version,actor,reason,config) VALUES(${r.version + 1},${actor},${q.reason},${JSON.stringify(checked)}::jsonb)`;
    });
  }
  return { ...(await current()), ...(await report(q)), estimate, reachable };
}
