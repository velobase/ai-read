import 'server-only';
import { randomUUID } from 'node:crypto';
import { database } from '@/prisma/database';
import type { Prisma } from '@/prisma/generated/client';
import { logException } from '@/logger';
import {
  defaultPreferences,
  type Campaign,
  type Category,
  type Channel,
  type NotificationPayload,
  type OutreachConfig,
  type Preferences,
} from '@/api-client/outreach';
import { digest, type Endpoint, pushProvider, sendEmail, sendPush } from './delivery-providers';
import { ProviderError } from '../delivery-transport';
import { current, localize } from './config';
import { disableEndpoint, retryAt } from './delivery-receipts';

export { validateSubscription } from './delivery-providers';

type Job = {
  id: string;
  user_id: string;
  campaign_id: string;
  category: Category;
  channels: Channel[];
  strategy: 'all' | 'fallback';
  payload: NotificationPayload & { pushCopies?: Record<string, { title: string; body: string }> };
  attempts: number;
  is_test: boolean;
  lease_token: string;
};
type Recipient = {
  locale: string;
  preferences: Partial<Preferences>;
  email: string;
  verified: boolean;
  unsubscribe_token: string;
  endpoint: Endpoint | null;
};
type Attempt = {
  id: string;
  status: string;
  provider: string;
  recipient_digest: string;
  attempts: number;
};
type Tx = Prisma.TransactionClient;

// The oldest due job wins per account. A crashed sender retains its exclusive slot
// until the same row is reclaimed with a new lease token.
async function claim(id: string) {
  return database.$queryRaw<Job[]>`
    WITH candidates AS (
      SELECT d.id FROM outreach_delivery d
      WHERE d.id=${id} AND ((d.status='sending' AND d.lease_until<=now())
      OR (d.status='queued' AND d.due_at<=now()
        AND NOT EXISTS (SELECT FROM outreach_delivery busy WHERE busy.user_id=d.user_id AND busy.status='sending')
        AND NOT EXISTS (SELECT FROM outreach_delivery prior WHERE prior.user_id=d.user_id
          AND prior.status='queued' AND (prior.due_at,prior.id)<(d.due_at,d.id)))
      ) FOR UPDATE OF d SKIP LOCKED
    )
    UPDATE outreach_delivery d SET status='sending',lease_token=gen_random_uuid()::text,
      lease_until=now()+interval '90 seconds', attempts=attempts+1
    FROM candidates WHERE d.id=candidates.id
    RETURNING d.id,d.user_id,d.campaign_id,d.category,d.channels,d.strategy,d.payload,d.attempts,d.is_test,d.lease_token`;
}

function enabled(job: Job, config: OutreachConfig, campaign?: Campaign) {
  if (!config.enabled) return false;
  if (job.is_test) return true;
  return (
    campaign?.enabled &&
    (!campaign.startAt || Date.parse(campaign.startAt) <= Date.now()) &&
    (!campaign.endAt || Date.parse(campaign.endAt) > Date.now())
  );
}

function eligible(endpoint: Endpoint, config: OutreachConfig, audience?: Campaign['audience']) {
  if (!config.platforms[endpoint.platform]) return false;
  if (audience?.platforms.length && !audience.platforms.includes(endpoint.platform)) return false;
  if (
    audience?.locales.length &&
    !audience.locales.some((locale) => {
      const actual = endpoint.locale.toLowerCase().replace('_', '-');
      const match = locale.toLowerCase().replace('_', '-');
      return actual === match || actual.startsWith(match + '-');
    })
  )
    return false;
  return true;
}

// Re-read consent, ownership and live token together immediately before each request.
// No transaction or pooled connection is held while waiting on an external service.
async function prepare(tx: Tx, job: Job, channel: Channel, installation: string) {
  // A rollout or emergency pause can arrive while the same batch is in flight.
  // Use the live policy, but keep the exact content/variant originally queued.
  const { config } = await current(tx);
  const campaign = config.campaigns.find((item) => item.id === job.campaign_id);
  if (!enabled(job, config, campaign) || !config.channels[channel]) return null;
  if (!job.is_test && !campaign?.channels.includes(channel)) return null;
  const [recipient] = await tx.$queryRaw<Recipient[]>`
    SELECT p.locale,p.preferences,p.unsubscribe_token,u.email,
      (u."emailVerified" IS NOT NULL OR EXISTS (
        SELECT FROM "Account" a WHERE a."userId"=u.id AND a.provider IN ('apple','google')
      )) AS verified,
      CASE WHEN e.installation_id IS NOT NULL THEN jsonb_build_object(
        'installation_id',e.installation_id,'token',e.token,'native_token',e.native_token,
        'subscription',e.subscription,'platform',e.platform,'locale',e.locale
      ) END AS endpoint
    FROM outreach_delivery d
    JOIN outreach_profile p ON p.user_id=d.user_id
    JOIN "User" u ON u.id=p.user_id
    LEFT JOIN outreach_endpoint e ON e.user_id=p.user_id AND e.installation_id=${installation} AND e.enabled
      AND (e.session_id IS NULL OR EXISTS (SELECT FROM "Session" ms
        WHERE ms.id=e.session_id AND ms."userId"=e.user_id AND ms.expires>(now() AT TIME ZONE 'UTC')))
    WHERE d.id=${job.id} AND d.status='sending' AND d.lease_token=${job.lease_token}
      AND d.lease_until>now() AND d.deleted_at IS NULL FOR UPDATE OF d`;
  if (!recipient) return null;
  const preferences = { ...defaultPreferences, ...recipient.preferences };
  if (!preferences[channel] || !preferences[job.category]) return null;
  const endpoint = recipient.endpoint;
  if (
    channel === 'email' &&
    (!recipient.email || !recipient.verified || !recipient.unsubscribe_token)
  )
    return null;
  if (
    channel === 'push' &&
    (!endpoint || !eligible(endpoint, config, job.is_test ? undefined : campaign?.audience))
  )
    return null;

  const provider =
    channel === 'push' ? pushProvider(endpoint!) : channel === 'email' ? 'resend' : 'inbox';
  const address =
    channel === 'push'
      ? provider === 'web'
        ? JSON.stringify(endpoint!.subscription)
        : provider === 'fcm'
          ? endpoint!.native_token
          : endpoint!.token
      : channel === 'email'
        ? recipient.email
        : job.user_id;
  if (!address) return null;
  const fingerprint = digest(address);
  const [attempt] = await tx.$queryRaw<Attempt[]>`
    INSERT INTO outreach_attempt AS a (id,delivery_id,channel,provider,installation_id,recipient_digest)
    VALUES (${randomUUID()},${job.id},${channel},${provider},${installation},${fingerprint})
    ON CONFLICT (delivery_id,channel,installation_id) DO UPDATE
    SET status='sending',attempts=a.attempts+1,updated_at=now()
    WHERE a.status IN ('retry','sending') AND a.recipient_digest=excluded.recipient_digest
      AND a.provider=excluded.provider
    RETURNING id,status,provider,recipient_digest,attempts`;
  if (!attempt) return null;
  await tx.$executeRaw`UPDATE outreach_delivery SET lease_until=now()+interval '90 seconds' WHERE id=${job.id}`;
  if (channel === 'inbox') {
    await tx.$executeRaw`UPDATE outreach_delivery SET inbox_at=coalesce(inbox_at,now()),
      sent_at=coalesce(sent_at,now()),delivered_at=coalesce(delivered_at,now()) WHERE id=${job.id}`;
    await tx.$executeRaw`UPDATE outreach_attempt SET status='sent', sent_at=now(), delivered_at=now(),
      updated_at=now() WHERE id=${attempt.id}`;
  }
  return {
    recipient,
    config,
    attempt,
    message: {
      userId: job.user_id,
      campaignId: job.campaign_id,
      payload:
        endpoint && job.payload.pushCopies
          ? { ...job.payload, ...localize(job.payload.pushCopies, endpoint.locale) }
          : job.payload,
      preview: preferences.preview,
      locale: endpoint?.locale || recipient.locale,
    },
  };
}

async function owned(tx: Tx, job: Job) {
  const rows = await tx.$queryRaw`SELECT id FROM outreach_delivery
    WHERE id=${job.id} AND status='sending' AND lease_token=${job.lease_token} FOR UPDATE`;
  return Array.isArray(rows) && rows.length > 0;
}

async function transmit(job: Job, channel: Channel, installation: string) {
  const prepared = await database.$transaction((tx) => prepare(tx, job, channel, installation));
  if (!prepared || channel === 'inbox') return;
  const { attempt, recipient, message, config } = prepared;
  let providerId: string | null;
  try {
    providerId =
      channel === 'push'
        ? await sendPush(recipient.endpoint!, message)
        : await sendEmail(message, recipient.email, recipient.unsubscribe_token);
  } catch (error) {
    logException('outreach.send', error, {
      deliveryId: job.id,
      campaignId: job.campaign_id,
      attemptId: attempt.id,
      provider: attempt.provider,
      attempt: attempt.attempts,
    });
    const failure =
      error instanceof ProviderError
        ? error
        : new ProviderError('transport_error', true, false, error);
    const retry = failure.retryable && attempt.attempts <= config.maxRetries;
    await database.$transaction(async (tx) => {
      if (!(await owned(tx, job))) return;
      const changed =
        await tx.$executeRaw`UPDATE outreach_attempt SET status=${retry ? 'retry' : 'failed'},
        last_error=${failure.code},updated_at=now() WHERE id=${attempt.id} AND status='sending'`;
      if (!changed) return; // A signed webhook may already have confirmed acceptance.
      if (failure.disableEndpoint) {
        await disableEndpoint(
          tx,
          job.user_id,
          installation,
          attempt.provider,
          attempt.recipient_digest,
          recipient.endpoint,
        );
      }
    });
    return retry ? retryAt(config, attempt.attempts, failure.retryAfterMs) : undefined;
  }
  await database.$transaction(async (tx) => {
    if (!(await owned(tx, job))) return;
    const changed =
      await tx.$executeRaw`UPDATE outreach_attempt SET status='sent',provider_id=${providerId},
      sent_at=now(),updated_at=now(),last_error=NULL,receipt_at=NULL,receipt_attempts=0,
      receipt_due_at=CASE WHEN provider='expo' THEN now()+interval '15 minutes' END
      WHERE id=${attempt.id} AND status='sending'`;
    if (changed)
      await tx.$executeRaw`UPDATE outreach_delivery SET sent_at=coalesce(sent_at,now()) WHERE id=${job.id}`;
  });
}

async function processJob(job: Job, config: OutreachConfig) {
  const campaign = config.campaigns.find((item) => item.id === job.campaign_id);
  let retry: Date | undefined;
  if (enabled(job, config, campaign)) {
    const successes = await database.$queryRaw<{ channel: Channel }[]>`
      SELECT DISTINCT channel FROM outreach_attempt WHERE delivery_id=${job.id} AND status='sent'`;
    for (const channel of job.channels) {
      if (job.strategy === 'fallback' && successes.some((row) => row.channel !== channel)) break;
      const destinations =
        channel === 'push'
          ? await database.$queryRaw<{ installation_id: string }[]>`
            SELECT installation_id FROM outreach_endpoint WHERE user_id=${job.user_id}
            AND enabled ORDER BY updated_at DESC,installation_id`
          : [{ installation_id: '' }];
      for (const { installation_id } of destinations) {
        if (channel === 'push' && !config.policy.allDevices) {
          const [started] = await database.$queryRaw<
            { installation_id: string; status: string }[]
          >`SELECT installation_id,status FROM outreach_attempt WHERE delivery_id=${job.id} AND channel='push' AND status IN ('sent','retry','sending') ORDER BY created_at LIMIT 1`;
          if (started?.status === 'sent') break;
          if (started && started.installation_id !== installation_id) continue;
        }
        const next = await transmit(job, channel, installation_id);
        if (next && (!retry || retry < next)) retry = next;
      }
      if (job.strategy === 'fallback') {
        const [accepted] = (await database.$queryRaw`SELECT id FROM outreach_attempt
          WHERE delivery_id=${job.id} AND status='sent' LIMIT 1`) as { id: string }[];
        if (retry || accepted) break;
      }
    }
  }
  await database.$transaction(async (tx) => {
    if (!(await owned(tx, job))) return;
    if (!retry) {
      await tx.$executeRaw`UPDATE outreach_attempt SET status='skipped',updated_at=now()
        WHERE delivery_id=${job.id} AND status IN ('retry','sending')`;
    }
    await tx.$executeRaw`
      UPDATE outreach_delivery d SET lease_token=NULL,lease_until=NULL,
        status=CASE WHEN ${!!retry} THEN 'queued'
          WHEN EXISTS (SELECT FROM outreach_attempt WHERE delivery_id=d.id AND status='sent') THEN 'sent'
          WHEN EXISTS (SELECT FROM outreach_attempt WHERE delivery_id=d.id AND status='failed') THEN 'failed'
          ELSE 'skipped' END,
        dispatch_after=now(),due_at=coalesce(${retry ?? null}::timestamptz,due_at),
        last_error=(SELECT last_error FROM outreach_attempt WHERE delivery_id=d.id AND last_error IS NOT NULL
          ORDER BY updated_at DESC LIMIT 1)
      WHERE d.id=${job.id}`;
  });
}

async function run(job: Job, config: OutreachConfig) {
  try {
    await processJob(job, config);
  } catch (error) {
    logException('outreach.dispatch', error, { deliveryId: job.id, campaignId: job.campaign_id });
    const retry = job.attempts <= config.maxRetries;
    await database.$executeRaw`UPDATE outreach_delivery SET status=${retry ? 'queued' : 'failed'},lease_token=NULL,
      lease_until=NULL,dispatch_after=now(),last_error='dispatch_error',due_at=${retryAt(config, job.attempts)}
      WHERE id=${job.id} AND lease_token=${job.lease_token} AND status='sending'`;
  }
}

export async function deliver(id: string) {
  const { config } = await current();
  if (!config.enabled) return;
  const [job] = await claim(id);
  if (job) await run(job, config);
  else
    await database.$executeRaw`UPDATE outreach_delivery SET dispatch_after=now()+interval '2 seconds'
    WHERE id=${id} AND status='queued'`;
}
