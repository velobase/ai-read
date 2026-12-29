import { Prisma } from '@/prisma/generated/client';
import type { Tx } from './config';
import type { Campaign, Platform, Preferences } from '@/api-client/outreach';
import { defaultPreferences } from '@/api-client/outreach';

export type Profile = {
  user_id: string;
  locale: string;
  timezone: string;
  country: string;
  platform: Platform | null;
  preferences: Partial<Preferences>;
  last_seen: Date;
  last_read: Date | null;
  last_story: Date | null;
  book_id: string | null;
  story_id: string | null;
  reads: number;
  stories: number;
  registered: Date;
  verified: boolean;
  paid: boolean;
  expires: Date | null;
  trial: boolean;
  turns: number;
  tags: string[];
  bucket: string | null;
  credit_expiry: Date | null;
  balance: string | null;
  devices: { platform: Platform; locale: string }[];
};
export async function profiles(tx: Tx, after = '', ids?: string[]) {
  if (ids && !ids.length) return [];
  return tx.$queryRaw<Profile[]>(Prisma.sql`
 SELECT p.*,u."createdAt" AT TIME ZONE 'UTC' registered,coalesce(w.turns,0) turns,coalesce(w.tags,'{}') tags,
  (u."emailVerified" IS NOT NULL OR EXISTS(SELECT 1 FROM "Account" ac WHERE ac."userId"=p.user_id AND ac.provider IN ('apple','google'))) verified,
  EXISTS(SELECT 1 FROM billing_purchase b WHERE b.wallet=w.id AND b.amount>b.refunded AND b.txn NOT LIKE 'sandbox:%') paid,
  s.ends expires,coalesce(s.ends>now() AND s.trial,false) trial,
  b.id bucket,b.expires credit_expiry,b.amount::text balance,
  coalesce((SELECT jsonb_agg(jsonb_build_object('platform',e.platform,'locale',e.locale))
  FROM outreach_endpoint e WHERE e.user_id=p.user_id AND e.enabled AND
  (e.session_id IS NULL OR EXISTS(SELECT FROM "Session" ms WHERE ms.id=e.session_id AND ms.expires>(now() AT TIME ZONE 'UTC')))),'[]'::jsonb) devices
 FROM outreach_profile p JOIN "User" u ON u.id=p.user_id LEFT JOIN billing_wallet w ON w.owner=p.user_id
 LEFT JOIN LATERAL (SELECT s.ends,EXISTS(SELECT 1 FROM billing_purchase a WHERE a.wallet=w.id AND a.source=s.source
   AND a.period_start=s.starts AND a.amount=0) trial FROM billing_subscription s WHERE s.wallet=w.id AND s.source NOT LIKE 'sandbox:%'
   ORDER BY s.ends DESC LIMIT 1) s ON true
 LEFT JOIN LATERAL (SELECT id,expires,amount FROM billing_bucket WHERE wallet=w.id AND expires>now() AND amount>0 ORDER BY expires,id LIMIT 1) b ON true
 WHERE p.user_id>${after} ${ids ? Prisma.sql`AND p.user_id IN (${Prisma.join(ids)})` : Prisma.empty}
 ORDER BY p.user_id LIMIT 300`);
}
export const day = 86400000;
export function matches(p: Profile, c: Campaign, now: number) {
  const a = c.audience;
  const age = (now - p.registered.getTime()) / day,
    idle = (now - p.last_seen.getTime()) / day;
  const subscriber = !!p.expires && p.expires.getTime() > now;
  const stages = [
    p.turns < 2 && 'S1',
    (p.stories > 0 || p.turns >= 2) && !subscriber && 'S2',
    !p.paid && !subscriber && 'S3',
    subscriber && 'S4',
    (p.paid || p.expires) && 'S5',
    idle >= 7 && 'S6',
  ];
  const consent = { ...defaultPreferences, ...p.preferences };
  if (!consent[c.category] || !c.channels.some((k) => consent[k])) return false;
  const eligible = ({ platform, locale }: Pick<Profile, 'platform' | 'locale'>) =>
    (!a.platforms.length || (!!platform && a.platforms.includes(platform))) &&
    (!a.locales.length ||
      a.locales.some(
        (l) =>
          locale.toLowerCase() === l.toLowerCase() ||
          locale.toLowerCase().startsWith(l.toLowerCase() + '-'),
      ));
  return (
    (eligible(p) || p.devices.some(eligible)) &&
    (!a.stages?.length || a.stages.some((s) => stages.includes(s))) &&
    (!a.countries.length || a.countries.some((v) => p.country.toUpperCase() === v.toUpperCase())) &&
    (!a.tags?.length || a.tags.some((tag) => p.tags.includes(tag))) &&
    (!a.userIds.length || a.userIds.includes(p.user_id)) &&
    (a.customer === 'any' ||
      (a.customer === 'free' && !p.paid) ||
      (a.customer === 'paid' && p.paid) ||
      (a.customer === 'subscriber' && subscriber) ||
      (a.customer === 'expired' && p.expires && !subscriber)) &&
    (!a.trialOnly || p.trial) &&
    age >= a.minAgeDays &&
    (!a.maxAgeDays || age < a.maxAgeDays + 1) &&
    idle >= a.minInactiveDays &&
    (!a.maxInactiveDays || idle < a.maxInactiveDays + 1) &&
    (!a.minIdleHours || idle * 24 >= a.minIdleHours) &&
    (!a.maxIdleHours || idle * 24 < a.maxIdleHours + 1) &&
    (!a.minTurns || p.turns >= a.minTurns) &&
    (!a.maxTurns || p.turns <= a.maxTurns) &&
    p.reads >= a.minReads &&
    p.stories >= a.minStories
  );
}
const clocks = new Map<string, Intl.DateTimeFormat>();
export function local(p: Profile, at: number) {
  let fmt = clocks.get(p.timezone);
  if (!fmt) {
    fmt = new Intl.DateTimeFormat('sv-SE', {
      timeZone: p.timezone,
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
      hourCycle: 'h23',
    });
    clocks.set(p.timezone, fmt);
  }
  const [date, time] = fmt.format(at).split(' ');
  return { date, time };
}
