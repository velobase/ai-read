import 'server-only';
import type { Offer, Platform, PurchaseEvent, Trigger } from '@/api-client/billing';
import {
  currentAppSessionId,
  currentRequestRoute,
  productionInstallationId,
  logException,
} from '@/logger';
import { Prisma } from '@/prisma/generated/client';
import { queueAppsFlyer } from './appsflyer-outbox';

type Tx = Prisma.TransactionClient;

function majorUnits(amount: number, currency: string) {
  const digits = new Intl.NumberFormat('en', { style: 'currency', currency }).resolvedOptions()
    .maximumFractionDigits!;
  return amount / 10 ** digits;
}

// Keep queue writes atomic with the business change, but never let an ad insertion
// failure poison a PostgreSQL transaction. No network calls in this scope.
async function enqueue(tx: Tx, kind: string, write: () => Promise<void>) {
  await tx.$executeRaw`SAVEPOINT appsflyer_events`;
  try {
    await write();
  } catch (error) {
    logException('appsflyer.enqueue', error, { kind });
    await tx.$executeRaw`ROLLBACK TO SAVEPOINT appsflyer_events`;
  }
  await tx.$executeRaw`RELEASE SAVEPOINT appsflyer_events`;
}

export async function registrationEvent(
  tx: Tx,
  userId: string,
  platform: Platform,
  method: 'google' | 'apple' | 'email',
  androidSignupId?: string,
) {
  if (platform === 'web' || !productionInstallationId(platform)) return;
  await enqueue(tx, 'registration', async () => {
    if (androidSignupId) {
      // Android's OAuth callback creates a web session before the app redeems its grant.
      // Only consume the single-use new-account marker for that exact OAuth flow.
      const matched = await tx.nativeAuthUse.deleteMany({
        where: { id: androidSignupId, expires: { gt: new Date() } },
      });
      if (!matched.count) return;
    }
    await queueAppsFlyer(tx, {
      id: 'reg:' + userId,
      name: 'af_complete_registration',
      userId,
      platform,
      values: { af_registration_method: method },
    });
  });
}

export async function storyActivationEvent(
  tx: Tx,
  userId: string,
  platform: string,
  storyId: string,
  installationId: string,
) {
  if (platform !== 'ios' && platform !== 'android') return;
  await enqueue(tx, 'activation', async () => {
    // Serialize simultaneous completions on different saves. Only actions, never
    // copied turns on a fork, the opening passage, or private continuations count.
    const first = 'first:' + userId;
    const activated = 'act:' + userId;
    const [config] = await tx.$queryRaw<{ activation_turns: number; events: string[] }[]>`
      SELECT c.activation_turns,c.events FROM appsflyer_settings c
      JOIN "Story" s ON s.id=${storyId} AND s.published AND s.deleted_at IS NULL
      JOIN appsflyer_device d ON d.user_id=${userId} AND d.platform=c.platform
        AND d.version=c.version AND d.installation_id=${installationId}::uuid
      WHERE c.platform=${platform} AND c.enabled AND c.encrypted_s2s_key IS NOT NULL
        AND (('first_interaction'=ANY(c.events)
          AND NOT EXISTS (SELECT 1 FROM appsflyer_outbox WHERE user_id=${userId} AND event_id=${first}))
        OR ('UserActivated'=ANY(c.events)
          AND NOT EXISTS (SELECT 1 FROM appsflyer_outbox WHERE user_id=${userId} AND event_id=${activated})))`;
    if (!config) return;
    await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended(${'appsflyer.turn:' + userId}, 0))`;
    const owner = userId.startsWith('guest:')
      ? Prisma.sql`s."guestHash"=${userId.slice('guest:'.length)}`
      : Prisma.sql`s."userId"=${userId}`;
    // Looking one turn beyond the milestone avoids replaying earlier milestones
    // if the user grants permission or the operator enables an event later.
    const [{ turns }] = await tx.$queryRaw<{ turns: number }[]>`
      SELECT count(*)::int AS turns FROM (
        SELECT 1 FROM "StorySave" s JOIN "StoryAction" a ON a."saveId"=s.id
        JOIN "StoryRevision" r ON r.id=s."revisionId"
        JOIN "Story" b ON b.id=r."storyId" AND b.published AND b.deleted_at IS NULL
        WHERE ${owner} AND s.source IS NULL AND a."productionInstallationId" IS NOT NULL
          AND a.state='done' AND a.platform IN ('ios','android')
        LIMIT ${config.activation_turns + 1}
      ) completed`;
    const event = { userId, platform, installationId, values: { af_content_id: storyId } } as const;
    if (turns === 1 && config.events.includes('first_interaction'))
      await queueAppsFlyer(tx, { ...event, id: first, name: 'first_interaction' });
    if (turns === config.activation_turns && config.events.includes('UserActivated'))
      await queueAppsFlyer(tx, { ...event, id: activated, name: 'UserActivated' });
  });
}

// The reader re-fetches a save when recovering from a disconnect. Count one
// successful open per save and app session and one start per new public save.
export async function storyOpenEvents(
  tx: Tx,
  userId: string,
  platform: Platform,
  storyId: string,
  saveId: string,
  startedAt?: Date,
) {
  if (platform === 'web' || !productionInstallationId(platform)) return;
  await enqueue(tx, 'story', async () => {
    const [published] = await tx.$queryRaw<unknown[]>`
      SELECT 1 FROM "Story" s JOIN appsflyer_settings c ON c.platform=${platform}
      WHERE s.id=${storyId} AND s.published AND s.deleted_at IS NULL
        AND c.enabled AND c.encrypted_s2s_key IS NOT NULL`;
    if (!published) return;
    const values = { af_content_id: storyId, af_content_type: 'story' };
    const session = currentAppSessionId();
    if (session)
      await queueAppsFlyer(tx, {
        id: 'view:' + saveId + ':' + session,
        name: 'af_content_view',
        platform,
        userId,
        values,
      });
    if (startedAt)
      await queueAppsFlyer(tx, {
        id: 'start:' + saveId,
        name: 'story_start',
        platform,
        userId,
        values,
        at: startedAt,
      });
  });
}

export async function paywallViewEvent(
  tx: Tx,
  userId: string,
  platform: Platform,
  version: number,
  wall: string,
  variant: string,
  reason: Trigger,
) {
  const session = currentAppSessionId();
  if (platform === 'web' || !session || !productionInstallationId(platform)) return;
  await enqueue(tx, 'paywall', () =>
    queueAppsFlyer(tx, {
      id: JSON.stringify(['wall', session, version, wall, variant]),
      name: 'paywall_view',
      platform,
      userId,
      values: { reason },
    }),
  );
}

export async function checkoutEvent(
  tx: Tx,
  userId: string,
  platform: Platform,
  orderId: string,
  offer: Offer,
) {
  if (platform === 'web' || !productionInstallationId(platform)) return;
  await enqueue(tx, 'checkout', () =>
    queueAppsFlyer(tx, {
      id: 'checkout:' + orderId,
      name: 'af_initiated_checkout',
      platform,
      userId,
      values: {
        af_order_id: orderId,
        af_content_id: offer.sku,
        af_content_type: offer.kind,
        af_currency: offer.mapping.currency,
        af_price: majorUnits(offer.mapping.amountMinor, offer.mapping.currency),
      },
    }),
  );
}

export async function creditSpendEvent(
  tx: Tx,
  userId: string,
  platform: Platform,
  id: string,
  action: string,
  charged: number,
  installationId: string,
) {
  if (platform === 'web' || charged <= 0 || userId.startsWith('guest:')) return;
  await enqueue(tx, 'credits', () =>
    queueAppsFlyer(tx, {
      id: 'spend:' + id,
      userId,
      platform,
      installationId,
      name: 'af_spent_credits',
      values: { af_order_id: id, af_content_id: action, af_price: charged },
    }),
  );
}

export async function storeEvent(tx: Tx, e: PurchaseEvent, refundDelta?: number) {
  const { platform, userId, transaction, subscriptionId, currency, occurredAt: at } = e;
  if (
    platform === 'web' ||
    userId.startsWith('guest:') ||
    !transaction.startsWith('live:') ||
    e.type === 'trial' ||
    e.amountMinor <= 0 ||
    refundDelta === 0
  )
    return;
  // A client-initiated verification or restore must use that specific installation.
  // Only store notifications and reconciliation workers may lack a client request.
  const client = currentRequestRoute() === '/api/billing';
  const installationId = client ? productionInstallationId(platform) : undefined;
  if (client && !installationId) return;
  await enqueue(tx, 'store', async () => {
    const amount = majorUnits(refundDelta === undefined ? e.amountMinor : -refundDelta, currency);
    const orderId = transaction.slice('live:'.length);
    const identifiers = {
      af_order_id: orderId,
      af_content_id: e.sku,
      ...(subscriptionId && platform === 'ios'
        ? { original_transaction_id: subscriptionId.slice('live:'.length) }
        : {}),
    };
    const values = { ...identifiers, af_revenue: amount, af_currency: currency };
    const context = { userId, platform, at, installationId: installationId ?? undefined } as const;
    if (refundDelta !== undefined) {
      // Stores return cumulative refunds. Send only the verified change. A reversal
      // restores that change without inventing a second purchase.
      await queueAppsFlyer(tx, { ...context, id: 'ref:' + e.eventId, name: 'af_refund', values });
      return;
    }
    // A trial conversion is the first paid order, even when the store calls it a renewal.
    const [previous] = subscriptionId
      ? await tx.$queryRaw<unknown[]>`SELECT 1 FROM billing_purchase
          WHERE wallet=${userId} AND platform=${platform} AND source=${subscriptionId}
            AND txn<>${transaction} AND amount>0 LIMIT 1`
      : [];
    if (previous) {
      await queueAppsFlyer(tx, {
        ...context,
        id: 'ren:' + orderId,
        name: 'subscription_renewal',
        values: { ...values, is_renewal: true },
      });
      return;
    }
    await queueAppsFlyer(tx, { ...context, id: 'pay:' + orderId, name: 'af_purchase', values });
    if (subscriptionId)
      await queueAppsFlyer(tx, {
        ...context,
        id: 'sub:' + orderId,
        name: 'af_subscribe',
        values: identifiers,
      });
  });
}
