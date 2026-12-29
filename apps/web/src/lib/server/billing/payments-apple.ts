import 'server-only';
import {
  APIError,
  APIException,
  AppStoreServerAPIClient,
  AutoRenewStatus,
  Environment,
  GetTransactionHistoryVersion,
  InAppOwnershipType,
  NotificationTypeV2 as Notice,
  OfferDiscountType,
  RevocationType,
  SignedDataVerifier,
  Status,
  Type,
  type JWSTransactionDecodedPayload as Transaction,
  type JWSRenewalInfoDecodedPayload as Renewal,
} from '@apple/app-store-server-library';
import { decodeJwt } from 'jose';
import { z } from 'zod';
import { database } from '@/prisma/database';
import { logException } from '@/logger';
import { getConfig } from './ledger';
import {
  BadSignature,
  check,
  requireEnvironment,
  requireProvider,
  webhook,
  type Delivery,
} from './payments-common';
import {
  remember,
  attempt,
  inspectChannel,
  pending,
  verified,
  unavailable,
  type AppleProof,
  type Target,
  type Tally,
} from './payments-evidence';
import {
  invalidReceipt,
  minorUnits,
  settleStore,
  type Actor,
  type Fact,
  type Receipt,
} from './payments-native';
import { appleStoreRoots } from './payments-apple-roots';

function apple(live: boolean) {
  requireProvider('ios');
  const environment = live ? Environment.PRODUCTION : Environment.SANDBOX;
  const bundle = process.env.APPLE_STORE_BUNDLE_ID!.trim();
  const app = Number(process.env.APPLE_STORE_APP_ID);
  check(Number.isSafeInteger(app) && app > 0, 'Invalid numeric Apple Store app identifier');
  const verifier = new SignedDataVerifier(appleStoreRoots, true, environment, bundle, app);
  const api = new AppStoreServerAPIClient(
    process.env.APPLE_STORE_PRIVATE_KEY!.trim().replace(/\\n/g, '\n'),
    process.env.APPLE_STORE_KEY_ID!.trim(),
    process.env.APPLE_STORE_ISSUER_ID!.trim(),
    bundle,
    environment,
  );
  return { environment, bundle, app, api, verifier, live };
}
type Store = ReturnType<typeof apple>;

// A decoded JWS may select a verifier, never an entitlement. Only official
// Apple roots, OCSP, the app ID, bundle and expected environment are trusted.
function environmentHint(signed: string, notification = false) {
  const data = decodeJwt(signed);
  const environment = notification
    ? (data.data as { environment?: unknown } | undefined)?.environment
    : data.environment;
  check(
    environment === Environment.PRODUCTION || environment === Environment.SANDBOX,
    'Invalid App Store environment',
  );
  return environment === Environment.PRODUCTION;
}
const holderOf = (t: Transaction) => t.appAccountToken?.toLowerCase();
type State = {
  notification?: string;
  reference?: string;
  time?: number;
  renewal?: Renewal;
  status?: number;
};

async function settle(store: Store, t: Transaction, state: State, actor?: Actor) {
  const holder = holderOf(t);
  check(
    t.environment === store.environment &&
      t.bundleId === store.bundle &&
      t.inAppOwnershipType === InAppOwnershipType.PURCHASED &&
      t.quantity === 1 &&
      holder &&
      t.productId &&
      t.transactionId &&
      t.purchaseDate &&
      t.signedDate,
    'StoreKit transaction identity, application or ownership mismatch',
  );
  const recurring = t.type === Type.AUTO_RENEWABLE_SUBSCRIPTION;
  check(recurring || t.type === Type.CONSUMABLE, 'Unsupported App Store product type');
  const trial = recurring && t.offerDiscountType === OfferDiscountType.FREE_TRIAL;
  check(
    t.currency && Number.isSafeInteger(t.price) && (trial ? t.price === 0 : t.price! > 0),
    'Missing signed App Store price',
  );
  const amount = minorUnits(t.currency, BigInt(t.price!), 3);
  const at = new Date(state.time ?? t.signedDate);
  const fact: Fact = {
    platform: 'ios',
    live: store.live,
    holder,
    productId: t.productId,
    orderId: t.transactionId,
    recurring,
    source: recurring ? t.originalTransactionId : undefined,
    purchased: new Date(t.purchaseDate),
    expires: recurring && t.expiresDate ? new Date(t.expiresDate) : undefined,
    at,
    reference: state.reference ?? String(+at),
    trial,
    amount,
    currency: t.currency,
  };
  const { status, renewal, notification } = state;
  if (notification === Notice.REFUND_REVERSED) {
    fact.reversed = true;
  } else if (
    t.revocationDate ||
    status === Status.REVOKED ||
    notification === Notice.REFUND ||
    notification === Notice.REVOKE
  ) {
    if (
      t.revocationType === RevocationType.REFUND_PRORATED ||
      (t.revocationPercentage != null && t.revocationPercentage < 100000)
    ) {
      const milliPercent = t.revocationPercentage;
      check(
        milliPercent &&
          Number.isSafeInteger(milliPercent) &&
          milliPercent > 0 &&
          milliPercent <= 100000,
        'Missing App Store refund percentage',
      );
      fact.refunded = Number((BigInt(amount) * BigInt(milliPercent) + 50000n) / 100000n);
    } else fact.revoked = true;
  }
  if (recurring) {
    if (renewal) {
      check(
        renewal.originalTransactionId === t.originalTransactionId &&
          renewal.environment === store.environment,
        'App Store renewal transaction mismatch',
      );
      if (renewal.autoRenewStatus === AutoRenewStatus.OFF) fact.state = 'cancel';
      if (renewal.autoRenewStatus === AutoRenewStatus.ON) fact.state = 'resume';
      if (
        renewal.gracePeriodExpiresDate &&
        (status === Status.BILLING_GRACE_PERIOD || notification === Notice.DID_FAIL_TO_RENEW)
      )
        fact.effectiveEnd = new Date(renewal.gracePeriodExpiresDate);
    }
    if (notification === Notice.RENEWAL_EXTENDED) fact.effectiveEnd = fact.expires;
    if (
      t.isUpgraded ||
      status === Status.EXPIRED ||
      status === Status.BILLING_RETRY ||
      notification === Notice.EXPIRED ||
      notification === Notice.GRACE_PERIOD_EXPIRED
    ) {
      fact.state = 'expire';
      fact.effectiveEnd = new Date(Math.min(+at, t.expiresDate ?? +at));
    }
  }
  await settleStore(fact, actor);
}

async function authority(store: Store, id: string) {
  const response = await store.api.getTransactionInfo(id);
  check(response.signedTransactionInfo, 'App Store did not return signed transaction data');
  const t = await store.verifier.verifyAndDecodeTransaction(response.signedTransactionInfo);
  check(t.transactionId === id, 'App Store transaction ID mismatch');
  return t;
}
async function currentState(
  store: Store,
  transaction: Transaction,
  onNewer?: (t: Transaction, state: State) => Promise<void>,
): Promise<State> {
  if (transaction.type !== Type.AUTO_RENEWABLE_SUBSCRIPTION) return {};
  const response = await store.api.getAllSubscriptionStatuses(transaction.transactionId!);
  check(
    response.bundleId === store.bundle &&
      response.environment === store.environment &&
      (!store.live || response.appAppleId === store.app),
    'App Store status application mismatch',
  );
  for (const group of response.data ?? [])
    for (const last of group.lastTransactions ?? []) {
      if (
        last.originalTransactionId !== transaction.originalTransactionId ||
        !last.signedTransactionInfo
      )
        continue;
      const current = await store.verifier.verifyAndDecodeTransaction(last.signedTransactionInfo);
      check(
        current.originalTransactionId === transaction.originalTransactionId,
        'Apple subscription chain mismatch',
      );
      if (current.transactionId !== transaction.transactionId && !onNewer) continue;
      const renewal = last.signedRenewalInfo
        ? await store.verifier.verifyAndDecodeRenewalInfo(last.signedRenewalInfo)
        : undefined;
      const state = {
        renewal,
        status: last.status,
        time: renewal?.signedDate ?? current.signedDate,
      };
      if (current.transactionId === transaction.transactionId) return state;
      await onNewer?.(current, state);
    }
  return {};
}
export async function verifyApple(actor: Actor, receipt: Receipt) {
  if (receipt.purchaseToken) invalidReceipt('Unexpected Apple purchase token');
  const store = apple(
    receipt.signedTransaction ? environmentHint(receipt.signedTransaction) : true,
  );
  const client = receipt.signedTransaction
    ? await store.verifier.verifyAndDecodeTransaction(receipt.signedTransaction)
    : undefined;
  const id = receipt.transactionId ?? client?.transactionId;
  if (
    !id ||
    !/^\d+$/.test(id) ||
    (client && (client.transactionId !== id || client.productId !== receipt.productId))
  )
    invalidReceipt('Invalid StoreKit transaction identifier');
  if (client && (!holderOf(client) || (actor.paymentId && holderOf(client) !== actor.paymentId)))
    invalidReceipt('StoreKit account mismatch');
  const evidence = await remember(
    { platform: 'ios', transactionId: id, live: client ? store.live : undefined },
    actor,
  );
  await attempt(evidence, () => appleLookup(evidence.proof as AppleProof, actor));
}

export async function appleLookup(proof: AppleProof, actor?: Actor) {
  const id = proof.transactionId;
  let store = apple(proof.live ?? true);
  const { config } = await getConfig();
  if (actor) requireEnvironment(config, actor.userId, store.live);
  let t: Transaction;
  try {
    t = await authority(store, id);
  } catch (error) {
    if (
      proof.live != null ||
      !actor ||
      !(error instanceof APIException) ||
      error.apiError !== APIError.TRANSACTION_ID_NOT_FOUND ||
      !(config.sandbox || config.sandboxAccounts.includes(actor.userId))
    )
      throw error;
    logException('billing.apple.lookupProduction', error, { transaction: id });
    store = apple(false);
    t = await authority(store, id);
  }
  const metadata = await currentState(store, t);
  await settle(
    store,
    t,
    {
      ...metadata,
      ...(proof.notification === Notice.REFUND_REVERSED && !t.revocationDate
        ? {
            notification: proof.notification,
            time: proof.time,
          }
        : {}),
    },
    actor,
  );
}

export const appleWebhook = webhook('apple', async (_request, body, context) => {
  const { signedPayload } = z
    .object({ signedPayload: z.string().min(1) })
    .parse(JSON.parse(body.toString('utf8')));
  await processAppleNotice(signedPayload, context);
});

async function processAppleNotice(
  signedPayload: string,
  context?: Delivery,
  expectedLive?: boolean,
) {
  const live = environmentHint(signedPayload, true);
  check(expectedLive == null || expectedLive === live, 'Unexpected Apple notification environment');
  const store = apple(live);
  let notification;
  try {
    notification = await store.verifier.verifyAndDecodeNotification(signedPayload);
  } catch (cause) {
    throw new BadSignature('Invalid Apple server notification', { cause });
  }
  const { data, notificationUUID, notificationType, signedDate } = notification;
  check(
    notificationUUID &&
      notificationType &&
      signedDate &&
      data?.bundleId === store.bundle &&
      data.environment === store.environment &&
      (!store.live || data.appAppleId === store.app),
    'Invalid Apple notification identity',
  );
  if (
    context &&
    !(await context.receive(notificationUUID, notificationType, {
      subtype: notification.subtype,
      environment: store.environment,
      bundleId: store.bundle,
    }))
  )
    return;
  if (
    !data.signedTransactionInfo ||
    notificationType === Notice.TEST ||
    notificationType === Notice.CONSUMPTION_REQUEST
  )
    return;
  const t = await store.verifier.verifyAndDecodeTransaction(data.signedTransactionInfo);
  check(t.transactionId, 'Apple notification lacks transaction identity');
  const evidence = await remember(
    {
      platform: 'ios',
      transactionId: t.transactionId,
      live,
      notification: notificationType,
      time: signedDate,
    },
    undefined,
    notificationUUID,
  );
  const renewal = data.signedRenewalInfo
    ? await store.verifier.verifyAndDecodeRenewalInfo(data.signedRenewalInfo)
    : undefined;
  await attempt(evidence, () =>
    settle(store, t, {
      reference: notificationUUID,
      notification: notificationType,
      time: signedDate,
      status: data.status,
      renewal,
    }),
  );
}

// v2 history includes completed consumables. It is scoped to an Apple account,
// so a signed receipt for a different ByPage account must never be imported.
export async function syncApple(actor: Actor) {
  const anchors = await database.$queryRaw<
    { holder: string; txn: string }[]
  >`SELECT DISTINCT ON (p.holder,split_part(p.txn,':',1))
    p.holder,p.txn FROM billing_payment_receipts p JOIN billing_identity i ON i.account_token=p.holder
    WHERE p.platform='ios' AND i.wallet=${actor.userId} ORDER BY p.holder,split_part(p.txn,':',1),p.paid_at DESC`;
  const { config } = await getConfig();
  const identities = await database.$queryRaw<{ account_token: string }[]>`SELECT i.account_token
    FROM billing_identity i JOIN billing_payment p ON p.id=i.account_token AND p.wallet=i.wallet
    WHERE i.wallet=${actor.userId} AND p.gateway='APPLE'`;
  const accepted = new Set(identities.map((i) => i.account_token));
  const seen = new Set<string>();
  for (const { txn } of anchors) {
    if (seen.has(txn)) continue;
    const [mode, id] = txn.split(':');
    if (mode === 'sandbox' && !config.sandbox && !config.sandboxAccounts.includes(actor.userId))
      continue;
    const store = apple(mode === 'live');
    let revision: string | null = null;
    const latest = new Map<string, Transaction>();
    do {
      const page = await store.api.getTransactionHistory(
        id,
        revision,
        {},
        GetTransactionHistoryVersion.V2,
      );
      check(
        page.environment === store.environment &&
          page.bundleId === store.bundle &&
          (!store.live || page.appAppleId === store.app),
        'App Store history application mismatch',
      );
      for (const jws of page.signedTransactions ?? []) {
        const t = await store.verifier.verifyAndDecodeTransaction(jws);
        if (!accepted.has(holderOf(t) ?? '') || !t.transactionId) continue;
        const key = mode + ':' + t.transactionId;
        if (seen.has(key)) continue;
        seen.add(key);
        await settle(store, t, {}, actor);
        if (
          t.type === Type.AUTO_RENEWABLE_SUBSCRIPTION &&
          t.originalTransactionId &&
          (latest.get(t.originalTransactionId)?.purchaseDate ?? 0) < (t.purchaseDate ?? 0)
        )
          latest.set(t.originalTransactionId, t);
      }
      if (page.hasMore)
        check(page.revision && page.revision !== revision, 'Missing Apple history cursor');
      revision = page.hasMore ? page.revision! : null;
    } while (revision);
    for (const t of latest.values()) await settle(store, t, await currentState(store, t), actor);
  }
}

export async function reconcileAppleOrder(target: Target) {
  if (!target.txn) return pending('等待 Apple 提交交易凭证');
  const [mode, id] = target.txn.split(':');
  if (!target.holder || !id || !['live', 'sandbox'].includes(mode))
    return unavailable('缺少有效的 Apple 交易绑定');
  const store = apple(mode === 'live');
  requireEnvironment((await getConfig()).config, target.wallet, store.live);
  const actor = { userId: target.wallet, accountToken: target.holder };
  const t = await authority(store, id);
  check(
    holderOf(t) === target.holder &&
      t.productId === target.product &&
      (!target.source || target.source === mode + ':' + t.originalTransactionId),
    'Apple order mismatch',
  );
  let newer: { t: Transaction; state: State } | undefined;
  const state = await currentState(store, t, async (current, metadata) => {
    newer = { t: current, state: metadata };
  });
  await settle(store, t, state, actor);
  if (newer) await settle(store, newer.t, newer.state, actor);
  return verified('Apple 交易、退款和最新订阅状态已核实');
}

export async function scanApple(from: Date, to: Date): Promise<Tally> {
  const { config } = await getConfig();
  const tally = { checked: 0, issues: 0 };
  for (const live of config.sandbox || config.sandboxAccounts.length ? [true, false] : [true]) {
    const store = apple(live);
    const cursors = new Set<string>();
    let cursor: string | null = null;
    do {
      const page = await store.api.getNotificationHistory(cursor, {
        startDate: +from,
        endDate: +to,
      });
      for (const item of page.notificationHistory ?? []) {
        await inspectChannel(tally, 'apple', String(tally.checked), async () => {
          check(item.signedPayload, 'Missing signed Apple notification');
          await processAppleNotice(item.signedPayload, undefined, live);
        });
      }
      if (!page.hasMore) break;
      check(
        page.paginationToken && !cursors.has(page.paginationToken),
        'Invalid Apple notification cursor',
      );
      cursor = page.paginationToken;
      cursors.add(cursor);
    } while (cursor);
  }
  return tally;
}
