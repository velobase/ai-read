import 'server-only';
import type { Prisma } from '@/prisma/generated/client';
import { database } from '@/prisma/database';
import { currentAppInstallationId, logException } from '@/logger';
import type { appsFlyerEvents } from '@/lib/appsflyer-events';
import { appsFlyerS2SConfig } from './appsflyer-settings';

export type AppsFlyerEvent = {
  id: string;
  userId: string;
  installationId?: string;
  platform: 'ios' | 'android';
  name: (typeof appsFlyerEvents)[number]['name'];
  values: Record<string, string | number | boolean>;
  at?: Date;
};

// Only server-derived product identifiers, amounts and registration method.
const fields = new Set([
  'af_registration_method',
  'af_content_id',
  'af_content_type',
  'reason',
  'af_order_id',
  'af_currency',
  'af_revenue',
  'af_price',
  'is_renewal',
  'original_transaction_id',
]);

// The caller wraps a group of related events in a savepoint inside the business transaction.
// A new account can complete registration before its first SDK UID reaches this server.
export async function queueAppsFlyer(
  tx: Prisma.TransactionClient,
  event: AppsFlyerEvent,
): Promise<void> {
  const { id, userId, platform, name, values, at = new Date() } = event;
  const guest = /^guest:[a-f0-9]{64}$/.test(userId);
  const registration = !guest && name === 'af_complete_registration';
  const synchronous =
    registration ||
    ['af_content_view', 'story_start', 'paywall_view', 'af_initiated_checkout'].includes(name);
  const installation = event.installationId ?? (synchronous ? currentAppInstallationId() : null);
  if (
    !installation &&
    (synchronous || ['first_interaction', 'UserActivated', 'af_spent_credits'].includes(name))
  )
    return;
  if (Object.keys(values).some((key) => !fields.has(key)))
    throw new Error('Unexpected AppsFlyer event field');
  await tx.$executeRaw`
    INSERT INTO appsflyer_outbox(user_id,account_id,event_id,event_name,platform,version,installation_id,binding_id,occurred_at,payload)
    SELECT ${userId},u.id,${id},${name},c.platform,c.version,coalesce(${installation}::uuid,d.installation_id),
      d.binding_id,${at},${JSON.stringify(values)}::jsonb
    FROM appsflyer_settings c
    LEFT JOIN "User" u ON u.id=${userId}
    LEFT JOIN LATERAL (
      SELECT b.installation_id,b.binding_id,b.uid FROM appsflyer_eligible_device b
      WHERE b.user_id=${userId} AND b.platform=c.platform AND b.version=c.version
        AND (${installation}::uuid IS NULL OR b.installation_id=${installation}::uuid)
        AND (${registration} OR b.bound_at<=${at}::timestamptz)
      ORDER BY b.updated_at DESC LIMIT 1
    ) d ON true
    WHERE c.platform=${platform} AND c.enabled AND ${name}=ANY(c.events)
      AND ${at}::timestamptz>=c.updated_at AND ${at}::timestamptz>now()-interval '24 hours'
      AND (${guest} OR (NOT u."isAdmin" AND lower(u.email) NOT IN ('apple-review@leafread.ai','google-review@leafread.ai')))
      AND (d.uid IS NOT NULL OR (${registration} AND (c.platform='android' OR EXISTS (
        SELECT 1 FROM device_installation i WHERE i.installation_id=${installation}::uuid AND i.platform='ios'
          AND i.att_status='authorized' AND i.appsflyer_version=c.version AND i.appsflyer_uid IS NOT NULL))))
    ON CONFLICT (user_id,event_id) DO NOTHING`;
}

type Claimed = Omit<AppsFlyerEvent, 'at'> & { at: Date; attempts: number; version: number };
type Outcome = 'accepted' | 'rejected' | 'pending' | 'cancelled';

// The claim outlives the HTTP timeout. No SQL connection is held during external I/O.
// The attempt counter fences late completions from a worker that lost its lease.
async function claim() {
  return database.$queryRaw<Claimed[]>`
    WITH ready AS (
      SELECT o.user_id,o.event_id,d.binding_id
      FROM appsflyer_outbox o
      JOIN appsflyer_eligible_device d ON d.user_id=o.user_id AND d.platform=o.platform AND d.version=o.version
        AND d.installation_id=o.installation_id
      JOIN appsflyer_settings c ON c.platform=o.platform AND c.version=o.version
      WHERE o.state='pending' AND o.next_attempt_at<=now() AND o.occurred_at>now()-interval '24 hours'
        AND d.uid IS NOT NULL AND c.enabled AND o.event_name=ANY(c.events)
        AND (o.binding_id=d.binding_id OR (o.binding_id IS NULL AND o.event_name='af_complete_registration'
          AND o.occurred_at>now()-interval '10 minutes'))
      ORDER BY o.next_attempt_at,o.occurred_at LIMIT 8 FOR UPDATE OF o SKIP LOCKED
    )
    UPDATE appsflyer_outbox o SET attempts=o.attempts+1, binding_id=r.binding_id,
      next_attempt_at=now()+interval '60 seconds'
    FROM ready r WHERE o.user_id=r.user_id AND o.event_id=r.event_id
    RETURNING o.user_id AS "userId",o.event_id AS id,o.event_name AS name,o.platform,
      o.occurred_at AS at,o.payload AS values,o.attempts,o.version`;
}

async function deliver(event: Claimed): Promise<Outcome> {
  const { platform, id, userId, values, at, name, attempts } = event;
  const config = await appsFlyerS2SConfig(platform);
  if (!config.enabled || config.version !== event.version || !config.events.includes(name))
    return 'cancelled';
  // The user may have signed out, withdrawn permission or changed device since claim.
  // A settings version change also permanently invalidates every earlier queued event.
  const [device] = await database.$queryRaw<{ uid: string; os: string | null }[]>`
    SELECT d.uid,d.os_version AS os
    FROM appsflyer_outbox o
    JOIN appsflyer_settings c ON c.platform=o.platform AND c.version=o.version
    JOIN appsflyer_eligible_device d ON d.user_id=o.user_id AND d.platform=o.platform
      AND d.version=o.version AND d.binding_id=o.binding_id AND d.installation_id=o.installation_id
    WHERE o.user_id=${userId} AND o.event_id=${id} AND o.attempts=${attempts}
      AND o.state='pending' AND o.next_attempt_at>now() AND d.uid IS NOT NULL
      AND c.enabled AND o.event_name=ANY(c.events)`;
  if (!device) return 'cancelled';
  const ios = platform === 'ios';
  const app = ios ? 'id' + config.appId : config.appId;
  const body = JSON.stringify({
    appsflyer_id: device.uid,
    att: ios ? 3 : undefined,
    customer_user_id: ios || userId.startsWith('guest:') ? undefined : userId,
    eventName: name,
    eventValue: config.api === 'api2' ? JSON.stringify(values) : values,
    eventTime: at.toISOString().slice(0, -1).replace('T', ' '),
    eventCurrency: values.af_currency,
    bundleIdentifier: ios ? 'com.velobase.bypage' : config.appId,
    os: device.os ?? undefined,
  });
  const info = { eventId: id, eventName: name, platform, attempts, api: config.api };
  if (config.api === 'api3' && Buffer.byteLength(body) > 1024) {
    logException('appsflyer.payload', new Error('Event exceeds AppsFlyer API3 1KB limit'), info);
    return 'rejected';
  }
  const endpoint =
    config.api === 'api2'
      ? 'https://api2.appsflyer.com/inappevent/'
      : 'https://api3.appsflyer.com/inappevent/';
  const response = await fetch(endpoint + encodeURIComponent(app), {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', authentication: config.authentication },
    redirect: 'error',
    body,
    signal: AbortSignal.timeout(10000),
  });
  const result = await response.text();
  if (response.ok) return 'accepted';
  logException(
    'appsflyer.response',
    new Error('AppsFlyer S2S request failed', { cause: { status: response.status, body: result } }),
    info,
  );
  return response.status === 408 || response.status === 429 || response.status >= 500
    ? 'pending'
    : 'rejected';
}

async function processEvent(event: Claimed) {
  let state: Outcome;
  try {
    state = await deliver(event);
  } catch (error) {
    logException('appsflyer.request', error, {
      eventId: event.id,
      eventName: event.name,
      platform: event.platform,
      attempts: event.attempts,
    });
    state = 'pending';
  }
  const backoffSeconds = Math.min(3600, 15 * 2 ** event.attempts);
  await database.$executeRaw`
    UPDATE appsflyer_outbox SET state=${state},
      payload=CASE WHEN ${state === 'pending'} THEN payload ELSE NULL END,
      next_attempt_at=now()+make_interval(secs=>${backoffSeconds}::int)
    WHERE user_id=${event.userId} AND event_id=${event.id} AND attempts=${event.attempts} AND state='pending'`;
}

let nextCleanup = 0;

async function cleanup() {
  // Settings changes immediately fence stale devices via the version join.
  // Discard their UIDs as well as those belonging to expired sessions.
  await database.$executeRaw`
    DELETE FROM appsflyer_device d WHERE NOT EXISTS (
      SELECT 1 FROM appsflyer_eligible_device e WHERE e.installation_id=d.installation_id AND e.binding_id=d.binding_id)`;
  await database.$executeRaw`
    UPDATE device_installation i SET appsflyer_uid=NULL,appsflyer_version=NULL,attribution='{}'
    WHERE i.appsflyer_uid IS NOT NULL AND NOT EXISTS (
      SELECT 1 FROM appsflyer_device d WHERE d.installation_id=i.installation_id AND d.version=i.appsflyer_version)`;
  await database.$executeRaw`DELETE FROM appsflyer_outbox
    WHERE account_id IS NULL AND occurred_at<=now()-interval '30 days'`;
  await database.$executeRaw`
    UPDATE appsflyer_outbox o SET state='cancelled',payload=NULL
    WHERE o.state='pending' AND (o.occurred_at<=now()-interval '24 hours'
      OR (o.binding_id IS NULL AND o.occurred_at<=now()-interval '10 minutes')
      OR NOT EXISTS (SELECT 1 FROM appsflyer_settings c WHERE c.platform=o.platform AND c.version=o.version
        AND c.enabled AND o.event_name=ANY(c.events))
      OR (o.binding_id IS NOT NULL AND NOT EXISTS (SELECT 1 FROM appsflyer_eligible_device d
        WHERE d.installation_id=o.installation_id AND d.binding_id=o.binding_id)))`;
}

export async function flushAppsFlyer(stopping: () => boolean) {
  if (Date.now() >= nextCleanup) {
    await cleanup();
    nextCleanup = Date.now() + 60_000;
  }
  while (!stopping()) {
    const jobs = await claim();
    const deliveries = await Promise.allSettled(jobs.map(processEvent));
    for (const [i, result] of deliveries.entries()) {
      if (result.status === 'rejected')
        logException('appsflyer.finish', result.reason, { eventId: jobs[i].id });
    }
    if (jobs.length < 8) break;
  }
}
