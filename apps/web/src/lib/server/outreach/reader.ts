import 'server-only';
import { z } from 'zod';
import { database } from '@/prisma/database';
import {
  defaultPreferences,
  platforms,
  type OutreachSnapshot,
  type NotificationPayload,
  type Preferences,
} from '@/api-client/outreach';
import { current, localize, OutreachError } from './config';
import { validateSubscription } from './delivery-providers';

const preference = z
  .strictObject({
    push: z.boolean(),
    email: z.boolean(),
    inbox: z.boolean(),
    account: z.boolean(),
    story: z.boolean(),
    reading: z.boolean(),
    marketing: z.boolean(),
    preview: z.boolean(),
  })
  .partial();
const identity = z.object({ installationId: z.uuid(), platform: z.enum(platforms) });
const schema = identity.extend({
  op: z.enum([
    'snapshot',
    'register',
    'settings',
    'read',
    'readAll',
    'open',
    'received',
    'event',
    'delete',
  ]),
  locale: z
    .string()
    .regex(/^[a-zA-Z0-9_-]{1,64}$/)
    .optional(),
  timezone: z
    .string()
    .max(128)
    .refine((v) => {
      try {
        new Intl.DateTimeFormat('en', { timeZone: v });
        return true;
      } catch {
        return false;
      }
    })
    .optional(),
  token: z
    .string()
    .regex(/^(Expo(nent)?PushToken)\[[a-zA-Z0-9_=-]+\]$/)
    .optional(),
  nativeToken: z
    .string()
    .regex(/^[a-zA-Z0-9:_=-]{16,2048}$/)
    .optional(),
  subscription: z.unknown().optional(),
  preferences: preference.optional(),
  id: z.uuid().optional(),
  via: z.enum(['push', 'email', 'inbox']).optional(),
  cursor: z.uuid().nullish(),
  event: z.enum(['visit', 'login', 'read', 'story', 'favorite']).optional(),
  targetId: z.string().max(512).optional(),
});
export async function revoke(body: unknown) {
  const { installationId, platform } = identity.parse(body);
  await database.$executeRaw`DELETE FROM outreach_endpoint WHERE installation_id=${installationId} AND platform=${platform}`;
  return { ok: true };
}
export async function reader(
  user: string,
  session: string | null,
  raw: unknown,
  country: string,
): Promise<OutreachSnapshot> {
  const q = schema.parse(raw);
  if ((q.platform === 'web') !== !session) throw new OutreachError('无效平台', 403);
  const { config } = await current();
  const enabled = config.enabled && config.channels.push && config.platforms[q.platform];
  return database.$transaction(async (tx) => {
    const { platform, installationId: device, op } = q;
    const active = op === 'event' && !!q.event;
    const prefs = op === 'settings' ? preference.parse(q.preferences) : {};
    const [p] = await tx.$queryRaw<
      { locale: string; timezone: string; preferences: Partial<Preferences> }[]
    >`
 INSERT INTO outreach_profile AS p (user_id,locale,timezone,country,platform,preferences)
 VALUES(${user},${q.locale || 'en'},${q.timezone || 'UTC'},${country},${platform},${JSON.stringify(prefs)}::jsonb)
 ON CONFLICT(user_id) DO UPDATE SET preferences=p.preferences||excluded.preferences,
 locale=coalesce(${q.locale ?? null},p.locale),timezone=coalesce(${q.timezone ?? null},p.timezone),
 country=coalesce(nullif(excluded.country,''),p.country),platform=CASE WHEN ${active} THEN excluded.platform ELSE coalesce(p.platform,excluded.platform) END,
 last_seen=CASE WHEN ${active} THEN now() ELSE p.last_seen END RETURNING locale,timezone,preferences`;
    const preferences = { ...defaultPreferences, ...p.preferences };
    let opened: NotificationPayload | undefined;
    if (op === 'register') {
      if (!enabled) throw new OutreachError('推送尚未启用', 409);
      const web = platform === 'web',
        sub = q.subscription;
      if (
        web ? !validateSubscription(sub) : !(q.token || (platform === 'android' && q.nativeToken))
      )
        throw new OutreachError('无效的推送设备');
      const token = web ? null : (q.token ?? null),
        native = platform === 'android' ? (q.nativeToken ?? null) : null;
      const endpoint = web && validateSubscription(sub) ? sub.endpoint : null;
      await tx.$executeRaw`DELETE FROM outreach_endpoint WHERE installation_id=${device} OR token=${token} OR native_token=${native} OR subscription->>'endpoint'=${endpoint}`;
      await tx.$executeRaw`INSERT INTO outreach_endpoint(installation_id,user_id,session_id,platform,token,native_token,subscription,locale,timezone)
    VALUES(${device},${user},${session},${platform},${token},${native},${web ? JSON.stringify(sub) : null}::jsonb,${p.locale},${p.timezone})`;
    } else if (op === 'event') {
      if (!q.event) throw new OutreachError('请选择事件');
      const id = q.targetId || '';
      await tx.$executeRaw`UPDATE outreach_profile SET
    last_read=CASE WHEN ${q.event}='read' THEN now() ELSE last_read END,reads=reads+CASE WHEN ${q.event}='read' THEN 1 ELSE 0 END,
    book_id=CASE WHEN ${q.event}='read' THEN ${id} ELSE book_id END,
    last_story=CASE WHEN ${q.event}='story' THEN now() ELSE last_story END,stories=stories+CASE WHEN ${q.event}='story' THEN 1 ELSE 0 END,
    story_id=CASE WHEN ${q.event}='story' THEN ${id} ELSE story_id END WHERE user_id=${user}`;
      await tx.$executeRaw`INSERT INTO outreach_event(user_id,kind,target_id) VALUES(${user},${q.event},${id})`;
    } else if (op === 'readAll') {
      await tx.$executeRaw`UPDATE outreach_delivery SET read_at=now() WHERE user_id=${user} AND inbox_at IS NOT NULL AND deleted_at IS NULL AND read_at IS NULL`;
    } else if (['open', 'received', 'read', 'delete'].includes(op)) {
      const id = z.uuid().parse(q.id);
      const [row] = await tx.$queryRaw<
        { payload: NotificationPayload }[]
      >`UPDATE outreach_delivery SET
   delivered_at=coalesce(delivered_at,now()),
   opened_channel=CASE WHEN ${op}='open' AND opened_at IS NULL AND ${q.via ?? null}::text=ANY(channels)
    THEN ${q.via ?? null}::text ELSE opened_channel END,
   opened_at=CASE WHEN ${op}='open' THEN coalesce(opened_at,now()) ELSE opened_at END,
   read_at=CASE WHEN ${op} IN ('open','read') THEN coalesce(read_at,now()) ELSE read_at END,
   deleted_at=CASE WHEN ${op}='delete' THEN now() ELSE deleted_at END
   WHERE id=${id} AND user_id=${user} AND deleted_at IS NULL AND (inbox_at IS NOT NULL OR ${op} IN ('received','open'))
   RETURNING payload-'pushCopies' AS payload`;
      if (!row) throw new OutreachError('找不到这条通知', 404);
      if (op === 'open') {
        opened = row.payload;
        if (opened.target === 'story' && opened.targetId) {
          const save = await tx.storySave.findFirst({
            where: {
              userId: user,
              revision: { story: { deletedAt: null } },
              OR: [{ id: opened.targetId }, { revision: { storyId: opened.targetId } }],
            },
            orderBy: { updatedAt: 'desc' },
            select: { id: true, source: true },
          });
          if (save)
            opened = { ...opened, storySaveId: save.id, isContinuation: save.source !== null };
        }
      }
      if (op === 'received' || (op === 'open' && q.via === 'push'))
        await tx.$executeRaw`UPDATE outreach_attempt SET delivered_at=coalesce(delivered_at,now()) WHERE delivery_id=${id} AND channel='push' AND installation_id=${device}`;
    }
    const [summary] = await tx.$queryRaw<
      { unread: number; registered: boolean }[]
    >`SELECT count(*)::int unread,EXISTS(SELECT 1 FROM outreach_endpoint
   WHERE user_id=${user} AND installation_id=${device} AND platform=${platform} AND enabled) registered FROM outreach_delivery
   WHERE user_id=${user} AND inbox_at IS NOT NULL AND read_at IS NULL AND deleted_at IS NULL`;
    const rows = await tx.$queryRaw<
      {
        payload: NotificationPayload;
        createdAt: Date;
        readAt: Date | null;
        openedAt: Date | null;
      }[]
    >`
 SELECT payload-'pushCopies' AS payload,inbox_at AS "createdAt",read_at AS "readAt",opened_at AS "openedAt" FROM outreach_delivery
 WHERE user_id=${user} AND inbox_at IS NOT NULL AND deleted_at IS NULL AND
 (${q.cursor ?? null}::text IS NULL OR (inbox_at,id)<(SELECT inbox_at,id FROM outreach_delivery WHERE id=${q.cursor ?? null} AND user_id=${user}))
 ORDER BY inbox_at DESC,id DESC LIMIT 31`;
    const { templates, ...primer } = config.primer;
    return {
      userId: user,
      enabled,
      publicKey: process.env.WEB_PUSH_PUBLIC_KEY || '',
      ...summary,
      preferences,
      opened,
      primer: { ...primer, ...localize(templates, p.locale) },
      messages: rows.slice(0, 30).map((r) => ({
        ...r.payload,
        createdAt: r.createdAt.toISOString(),
        readAt: r.readAt?.toISOString() ?? null,
        openedAt: r.openedAt?.toISOString() ?? null,
      })),
      cursor: rows.length > 30 ? rows[29].payload.deliveryId : null,
    };
  });
}
