import 'server-only';
import { createCipheriv, createDecipheriv, createHash, randomBytes } from 'node:crypto';
import { JWT, OAuth2Client } from 'google-auth-library';
import { z } from 'zod';
import { database } from '@/prisma/database';
import { logException } from '@/logger';
import { BillingError } from './config';
import {
  remember,
  attempt,
  inspectChannel,
  pending,
  verified,
  unavailable,
  type PlayProof,
  type Target,
  type Tally,
} from './payments-evidence';
import { accountTokenOwner, getConfig, type Tx } from './ledger';
import { BadSignature, check, mappingFor, requireProvider, webhook } from './payments-common';
import {
  invalidReceipt,
  minorUnits,
  settleStore,
  type Actor,
  type Fact,
  type Receipt,
} from './payments-native';

const id = z.string().min(1);
const money = z.object({
  currencyCode: z.string().regex(/^[A-Z]{3}$/),
  units: z.string().regex(/^\d+$/).optional(),
  nanos: z.int().min(0).max(999999999).optional(),
});
const orderSchema = z.object({
  orderId: id,
  purchaseToken: id,
  state: id,
  total: money,
  createTime: id,
  lastEventTime: id.optional(),
  lineItems: z
    .array(
      z.object({
        productId: id,
        oneTimePurchaseDetails: z.object({}).optional(),
        subscriptionDetails: z
          .object({
            basePlanId: id,
            servicePeriodStartTime: id,
            servicePeriodEndTime: id,
            offerPhaseDetails: z.object({ freeTrialDetails: z.object({}).optional() }).optional(),
            offerPhase: id.optional(),
          })
          .optional(),
      }),
    )
    .length(1),
  orderHistory: z
    .object({
      processedEvent: z.object({ eventTime: id.optional() }).optional(),
      partialRefundEvents: z
        .array(z.object({ state: id, refundDetails: z.object({ total: money }) }))
        .optional(),
    })
    .optional(),
});
type PlayOrder = z.infer<typeof orderSchema>;
const oneTimeSchema = z.object({
  obfuscatedExternalAccountId: z.uuid(),
  orderId: id.optional(),
  testPurchaseContext: z.object({}).optional(),
  purchaseStateContext: z.object({ purchaseState: id }),
  productLineItem: z
    .array(
      z.object({
        productId: id,
        productOfferDetails: z
          .object({ quantity: z.int().positive().optional(), consumptionState: id.optional() })
          .optional(),
      }),
    )
    .length(1),
});
const subscriptionSchema = z.object({
  externalAccountIdentifiers: z.object({ obfuscatedExternalAccountId: z.uuid() }).optional(),
  acknowledgementState: id.optional(),
  linkedPurchaseToken: id.optional(),
  testPurchase: z.object({}).optional(),
  subscriptionState: id,
  lineItems: z.array(
    z.object({
      productId: id,
      latestSuccessfulOrderId: id.optional(),
      expiryTime: id.optional(),
      offerDetails: z.object({ basePlanId: id }).optional(),
      autoRenewingPlan: z.object({ autoRenewEnabled: z.boolean().optional() }).optional(),
      deferredItemReplacement: z.object({ productId: id.optional() }).optional(),
    }),
  ),
});
const digest = (token: string) => createHash('sha256').update(token).digest('hex');
function encryptionKey() {
  const key = Buffer.from(process.env.GOOGLE_PLAY_TOKEN_KEY!.trim(), 'base64');
  check(key.length === 32, 'GOOGLE_PLAY_TOKEN_KEY must contain 32 bytes');
  return key;
}
function encrypt(token: string) {
  const nonce = randomBytes(12);
  const cipher = createCipheriv('aes-256-gcm', encryptionKey(), nonce);
  cipher.setAAD(Buffer.from(digest(token)));
  const ciphertext = Buffer.concat([cipher.update(token, 'utf8'), cipher.final()]);
  return Buffer.concat([nonce, cipher.getAuthTag(), ciphertext]).toString('base64');
}
function decrypt(row: { digest: string; encrypted: string }) {
  const data = Buffer.from(row.encrypted, 'base64');
  const decipher = createDecipheriv('aes-256-gcm', encryptionKey(), data.subarray(0, 12));
  decipher.setAAD(Buffer.from(row.digest));
  decipher.setAuthTag(data.subarray(12, 28));
  const token = Buffer.concat([decipher.update(data.subarray(28)), decipher.final()]).toString(
    'utf8',
  );
  check(digest(token) === row.digest, 'Play token digest mismatch');
  return token;
}

const encode = encodeURIComponent;
const packageName = () => process.env.GOOGLE_PLAY_PACKAGE_NAME!.trim();
let auth: JWT | undefined;
async function publisher(path: string, method = 'GET'): Promise<unknown> {
  requireProvider('android');
  if (!auth) {
    const keys = z
      .object({ client_email: z.email(), private_key: id })
      .parse(JSON.parse(process.env.GOOGLE_PLAY_SERVICE_ACCOUNT_JSON!));
    auth = new JWT({
      email: keys.client_email,
      key: keys.private_key,
      scopes: ['https://www.googleapis.com/auth/androidpublisher'],
    });
  }
  const { token } = await auth.getAccessToken();
  check(token, 'Google Play service account access denied');
  const response = await fetch(
    'https://androidpublisher.googleapis.com/androidpublisher/v3/applications/' +
      encode(packageName()) +
      '/' +
      path,
    {
      method,
      headers: { Authorization: 'Bearer ' + token, 'Content-Type': 'application/json' },
      cache: 'no-store',
      redirect: 'error',
      body: method === 'POST' && path.endsWith(':acknowledge') ? '{}' : undefined,
    },
  );
  const raw = await response.text();
  if (!response.ok)
    throw new Error('Google Play Developer API returned ' + response.status, {
      cause: { response: raw, requestId: response.headers.get('x-guploader-uploadid') },
    });
  if (!raw) return;
  try {
    return JSON.parse(raw) as unknown;
  } catch (error) {
    throw new Error('Invalid Google Play API response', { cause: { error, response: raw } });
  }
}

function units(m: z.infer<typeof money>) {
  return minorUnits(m.currencyCode, BigInt(m.units ?? '0') * 1000000000n + BigInt(m.nanos ?? 0), 9);
}

type PlayContext = {
  token: string;
  recurring: boolean;
  actor?: Actor;
  orderId?: string;
  voided?: boolean;
  message?: string;
  productId?: string;
};
async function order(ctx: PlayContext, id: string): Promise<PlayOrder> {
  const data = orderSchema.parse(await publisher('orders/' + encode(id)));
  validateOrder(ctx, id, data);
  return data;
}
function validateOrder(ctx: PlayContext, id: string, data: PlayOrder) {
  check(
    data.orderId === id && data.purchaseToken === ctx.token,
    'Play order purchase token mismatch',
  );
  check(
    ['PROCESSED', 'PARTIALLY_REFUNDED', 'REFUNDED', 'PENDING_REFUND'].includes(data.state),
    'Google Play order has not been processed',
  );
  if (ctx.voided)
    check(
      data.state === 'PARTIALLY_REFUNDED' || data.state === 'REFUNDED',
      'Voided Play order awaiting confirmation',
    );
}

type TokenRow = {
  finalized: boolean;
  expires: Date | null;
  digest: string;
  encrypted: string;
  holder: string;
  live: boolean;
  source: string | null;
  product: string;
};
async function prior(token: string) {
  const [row] = await database.$queryRaw<
    TokenRow[]
  >`SELECT * FROM billing_play_tokens WHERE digest=${digest(token)}`;
  return row;
}
async function bindToken(tx: Tx, token: string, f: Fact, externalHolder?: string) {
  if (externalHolder && externalHolder !== f.holder) {
    const previous = await accountTokenOwner(tx, f.holder);
    check(
      previous && previous === (await accountTokenOwner(tx, externalHolder)),
      'Linked Play subscription wallet mismatch',
    );
  }
  const saved =
    await tx.$executeRaw`INSERT INTO billing_play_tokens(digest,encrypted,holder,live,product,source,expires)
    VALUES (${digest(token)},${encrypt(token)},${f.holder},${f.live},${f.productId},${f.source ?? null},${f.effectiveEnd ?? f.expires ?? null})
    ON CONFLICT(digest) DO UPDATE SET updated=now(),expires=GREATEST(billing_play_tokens.expires,excluded.expires)
    WHERE billing_play_tokens.holder=excluded.holder AND billing_play_tokens.live=excluded.live AND
      billing_play_tokens.source IS NOT DISTINCT FROM excluded.source AND billing_play_tokens.product=excluded.product`;
  check(saved === 1, 'Play purchase token is already bound to a different account or plan');
}

function facts(ctx: PlayContext, o: PlayOrder, holder: string, live: boolean) {
  const detail = o.lineItems[0];
  const sub = detail.subscriptionDetails;
  const amount = units(o.total);
  check(
    !!sub === ctx.recurring && (sub || detail.oneTimePurchaseDetails),
    'Play order item type mismatch',
  );
  check(!ctx.productId || ctx.productId === detail.productId, 'Play order product mismatch');
  const revoked = o.state === 'REFUNDED';
  let refunded = 0;
  for (const refund of o.orderHistory?.partialRefundEvents ?? []) {
    if (refund.state !== 'PROCESSED_SUCCESSFULLY') continue;
    check(
      refund.refundDetails.total.currencyCode === o.total.currencyCode,
      'Play refund currency mismatch',
    );
    refunded += units(refund.refundDetails.total);
  }
  check(
    refunded <= amount && (o.state !== 'PARTIALLY_REFUNDED' || refunded > 0),
    'Invalid Play partial refund',
  );
  const trial = !!sub?.offerPhaseDetails?.freeTrialDetails || sub?.offerPhase === 'FREE_TRIAL';
  const at = new Date();
  const fact: Fact = {
    platform: 'android',
    holder,
    live,
    orderId: o.orderId,
    productId: detail.productId,
    recurring: !!sub,
    amount,
    currency: o.total.currencyCode,
    revoked,
    refunded: revoked ? amount : refunded,
    trial,
    purchased: new Date(
      sub?.servicePeriodStartTime ?? o.orderHistory?.processedEvent?.eventTime ?? o.createTime,
    ),
    expires: sub ? new Date(sub.servicePeriodEndTime) : undefined,
    plan: sub?.basePlanId,
    at,
    reference: ctx.message ?? String(+at),
  };
  return fact;
}

// Both the handset and Pub/Sub can trigger this. Never acknowledge a purchase
// before the durable credit transaction commits. If Google accepted a previous
// call but the response was lost, its canonical state makes the retry a no-op.
async function finalize(ctx: PlayContext, fact: Fact, done: boolean) {
  if (!done && !fact.revoked) {
    const path = ctx.recurring ? 'subscriptions/' : 'products/';
    try {
      await publisher(
        'purchases/' +
          path +
          encode(fact.productId) +
          '/tokens/' +
          encode(ctx.token) +
          (ctx.recurring ? ':acknowledge' : ':consume'),
        'POST',
      );
    } catch (error) {
      logException('billing.google.finalize', error, { transaction: fact.orderId });
      const finalized = ctx.recurring
        ? (await subscription(ctx.token)).acknowledgementState ===
          'ACKNOWLEDGEMENT_STATE_ACKNOWLEDGED'
        : (await pack(ctx.token)).productLineItem[0].productOfferDetails?.consumptionState ===
          'CONSUMPTION_STATE_CONSUMED';
      if (!finalized) throw error;
    }
  }
  await database.$executeRaw`UPDATE billing_play_tokens SET finalized=true WHERE digest=${digest(ctx.token)}`;
}

async function pack(token: string) {
  return oneTimeSchema.parse(await publisher('purchases/productsv2/tokens/' + encode(token)));
}
async function subscription(token: string) {
  return subscriptionSchema.parse(
    await publisher('purchases/subscriptionsv2/tokens/' + encode(token)),
  );
}
async function processPack(ctx: PlayContext) {
  const purchase = await pack(ctx.token);
  const item = purchase.productLineItem[0];
  const state = purchase.purchaseStateContext.purchaseState;
  if (state === 'PENDING')
    throw new BillingError('purchase_pending', 'Google Play purchase has not completed', 409);
  if (state === 'CANCELLED' && !purchase.orderId)
    throw new BillingError('purchase_canceled', 'Google Play purchase canceled', 409);
  check(
    purchase.orderId &&
      (!ctx.orderId || ctx.orderId === purchase.orderId) &&
      (item.productOfferDetails?.quantity ?? 1) === 1,
    'Unexpected Play order or quantity',
  );
  const data = await order(ctx, purchase.orderId);
  check(
    item.productId === data.lineItems[0].productId &&
      (state === 'PURCHASED' || data.state === 'REFUNDED'),
    'Play one-time item does not match successful order',
  );
  const fact = facts(
    ctx,
    data,
    purchase.obfuscatedExternalAccountId,
    !purchase.testPurchaseContext,
  );
  await settleStore(fact, ctx.actor, (tx) => bindToken(tx, ctx.token, fact));
  await finalize(
    ctx,
    fact,
    item.productOfferDetails?.consumptionState === 'CONSUMPTION_STATE_CONSUMED',
  );
}
async function processSub(ctx: PlayContext) {
  const sub = await subscription(ctx.token);
  const state = sub.subscriptionState.replace(/^SUBSCRIPTION_STATE_/, '');
  if (state === 'PENDING')
    throw new BillingError('purchase_pending', 'Google Play subscription is pending', 409);
  if (state === 'PENDING_PURCHASE_CANCELED')
    throw new BillingError('purchase_canceled', 'Pending subscription canceled', 409);
  check(
    ['ACTIVE', 'CANCELED', 'IN_GRACE_PERIOD', 'ON_HOLD', 'PAUSED', 'EXPIRED'].includes(state),
    'Unrecognized Play subscription state',
  );
  const owned = sub.lineItems.filter((line) => line.latestSuccessfulOrderId);
  check(owned.length === 1, 'Ambiguous Google Play subscription items');
  const current = owned[0];
  const orderId = ctx.orderId ?? current.latestSuccessfulOrderId!;
  const o = await order(ctx, orderId);
  const linked = sub.linkedPurchaseToken ? await prior(sub.linkedPurchaseToken) : undefined;
  const existing = await prior(ctx.token);
  const external = sub.externalAccountIdentifiers?.obfuscatedExternalAccountId;
  const holder = existing?.holder ?? external ?? linked?.holder;
  check(holder, 'Google Play subscription has no verified account');
  const fact = facts(ctx, o, holder, !sub.testPurchase);
  check(
    !linked || (linked.live === fact.live && linked.source),
    'Invalid linked Google Play purchase',
  );
  fact.source = existing?.source ?? linked?.source ?? digest(sub.linkedPurchaseToken ?? ctx.token);
  const latest = orderId === current.latestSuccessfulOrderId;
  if (latest) {
    check(
      current.productId === fact.productId && current.offerDetails?.basePlanId === fact.plan,
      'Google Play product or base plan mismatch',
    );
    const end = current.expiryTime ? new Date(current.expiryTime) : fact.expires!;
    const expired = ['EXPIRED', 'PAUSED', 'ON_HOLD'].includes(state);
    fact.state = expired
      ? 'expire'
      : current.autoRenewingPlan?.autoRenewEnabled
        ? 'resume'
        : 'cancel';
    fact.effectiveEnd = expired ? new Date(Math.min(+fact.at, +end)) : end;
  }
  await settleStore(fact, ctx.actor, async (tx) => {
    if (linked && linked.holder !== holder) {
      check(
        (await accountTokenOwner(tx, linked.holder)) === (await accountTokenOwner(tx, holder)),
        'Linked Play order belongs to another wallet',
      );
    }
    await bindToken(tx, ctx.token, fact, external);
  });
  if (latest)
    await finalize(ctx, fact, sub.acknowledgementState === 'ACKNOWLEDGEMENT_STATE_ACKNOWLEDGED');
}
async function processPlay(ctx: PlayContext) {
  check(ctx.token && !['.', '..'].includes(ctx.token), 'Invalid Play token');
  if (ctx.voided && ctx.orderId) {
    // Expired subscription tokens eventually stop resolving in subscriptionsv2.
    // A prior authenticated token binding and a matching refunded Play order
    // still identify the exact wallet and billing period for a late reversal.
    const known = await prior(ctx.token);
    if (known) {
      check(!!known.source === ctx.recurring, 'Voided Play item type mismatch');
      const data = await order(ctx, ctx.orderId);
      const fact = facts(ctx, data, known.holder, known.live);
      check(fact.productId === known.product, 'Voided Play product mismatch');
      fact.source = known.source ?? undefined;
      await settleStore(fact);
      return;
    }
  }
  if (ctx.recurring) await processSub(ctx);
  else await processPack(ctx);
}

async function submitPlay(ctx: PlayContext) {
  const e = await remember(
    {
      platform: 'android',
      encrypted: encrypt(ctx.token),
      digest: digest(ctx.token),
      recurring: ctx.recurring,
      orderId: ctx.orderId,
      productId: ctx.productId,
      voided: ctx.voided,
    },
    ctx.actor,
    ctx.message,
  );
  const result = await attempt(e, () => processPlay(ctx));
  if (ctx.actor && result.outcome !== 'verified')
    throw new BillingError('purchase_pending', result.reason, 409);
}

export async function replayPlay(proof: PlayProof, actor?: Actor, message?: string) {
  await processPlay({
    token: decrypt(proof),
    recurring: proof.recurring,
    orderId: proof.orderId,
    productId: proof.productId,
    voided: proof.voided,
    message,
    actor,
  });
}

export async function verifyPlay(actor: Actor, receipt: Receipt) {
  if (
    !receipt.purchaseToken ||
    ['.', '..'].includes(receipt.purchaseToken) ||
    receipt.signedTransaction
  )
    invalidReceipt('Play purchase token is required');
  const { product } = mappingFor((await getConfig()).config, 'android', receipt.productId);
  await submitPlay({
    token: receipt.purchaseToken,
    recurring: product.kind === 'subscription',
    actor,
  });
}
export async function syncPlay(actor: Actor) {
  const { config } = await getConfig();
  const sandbox = config.sandbox || config.sandboxAccounts.includes(actor.userId);
  const tokens = await database.$queryRaw<TokenRow[]>`SELECT p.* FROM billing_play_tokens p
    JOIN billing_identity i ON p.holder=i.account_token
    WHERE i.wallet=${actor.userId} AND (p.live OR ${sandbox})
      AND (NOT p.finalized OR p.expires>now()-interval '60 days') ORDER BY p.updated DESC`;
  for (const token of tokens)
    await processPlay({ token: decrypt(token), recurring: !!token.source, actor });
}

const push = z.object({
  subscription: id,
  message: z.object({ messageId: id, data: id }),
});
const notification = z.object({
  packageName: id,
  testNotification: z.object({}).optional(),
  subscriptionNotification: z
    .object({ purchaseToken: id, notificationType: z.int(), subscriptionId: id.optional() })
    .optional(),
  oneTimeProductNotification: z
    .object({ purchaseToken: id, notificationType: z.int(), sku: id })
    .optional(),
  voidedPurchaseNotification: z
    .object({ purchaseToken: id, orderId: id, productType: z.union([z.literal(1), z.literal(2)]) })
    .optional(),
});
const oidc = new OAuth2Client();

export const googleWebhook = webhook('google', async (request, body, context) => {
  requireProvider('android');
  const authorization = /^Bearer ([^\s]+)$/i.exec(request.headers.get('authorization') ?? '');
  if (!authorization) throw new BadSignature('Pub/Sub bearer token is missing');
  try {
    const ticket = await oidc.verifyIdToken({
      idToken: authorization[1],
      audience: process.env.GOOGLE_PLAY_RTDN_AUDIENCE!.trim(),
    });
    const claims = ticket.getPayload();
    check(
      claims &&
        ['https://accounts.google.com', 'accounts.google.com'].includes(claims.iss) &&
        claims.email_verified === true &&
        claims.email === process.env.GOOGLE_PLAY_RTDN_SERVICE_ACCOUNT!.trim(),
      'Wrong Pub/Sub push identity',
    );
  } catch (cause) {
    throw new BadSignature('Invalid Pub/Sub OIDC token', { cause });
  }
  const envelope = push.parse(JSON.parse(body.toString('utf8')));
  check(
    envelope.subscription === process.env.GOOGLE_PLAY_RTDN_SUBSCRIPTION!.trim(),
    'Unexpected Pub/Sub subscription',
  );
  const event = notification.parse(
    JSON.parse(Buffer.from(envelope.message.data, 'base64').toString('utf8')),
  );
  check(event.packageName === packageName(), 'Wrong Google Play application');
  const message = envelope.message.messageId;
  const type = event.testNotification
    ? 'TEST'
    : event.voidedPurchaseNotification
      ? 'VOIDED_PURCHASE'
      : event.subscriptionNotification
        ? 'SUBSCRIPTION_' + event.subscriptionNotification.notificationType
        : 'ONE_TIME_PRODUCT_' + event.oneTimeProductNotification?.notificationType;
  if (!(await context.receive(message, type, { packageName: event.packageName }))) return;
  if (event.testNotification) return;
  // Pub/Sub only authenticates the delivery identity. Treat the notification
  // as a hint; the publisher API must confirm token, account, order and status.
  const {
    oneTimeProductNotification: pack,
    subscriptionNotification: plan,
    voidedPurchaseNotification: voided,
  } = event;
  check([pack, plan, voided].filter(Boolean).length === 1, 'Unexpected Play notification envelope');
  if (voided) {
    await submitPlay({
      token: voided.purchaseToken,
      orderId: voided.orderId,
      recurring: voided.productType === 1,
      voided: true,
      message,
    });
  } else if (plan) {
    await submitPlay({
      token: plan.purchaseToken,
      recurring: true,
      message,
      productId: plan.subscriptionId,
    });
  } else if (pack) {
    await submitPlay({
      token: pack.purchaseToken,
      recurring: false,
      message,
      productId: pack.sku,
    });
  }
});

export async function reconcileGoogleOrder(target: Target) {
  if (!target.txn) return pending('等待 Google Play 提交购买令牌');
  const [mode, orderId] = target.txn.split(':');
  if (!target.holder || !orderId || !['live', 'sandbox'].includes(mode))
    return unavailable('缺少有效的 Play 订单绑定');
  const live = mode === 'live';
  const source = target.source?.slice(mode.length + 1) ?? null;
  check(!target.source || target.source.startsWith(mode + ':'), 'Play source environment mismatch');
  const tokens = await database.$queryRaw<TokenRow[]>`SELECT p.* FROM billing_play_tokens p
    JOIN billing_identity i ON i.account_token=p.holder
    WHERE i.wallet=${target.wallet} AND p.holder=${target.holder} AND p.live=${live}
      AND p.source IS NOT DISTINCT FROM ${source} AND p.product=${target.product}`;
  if (!tokens.length) return unavailable('尚无可核实的 Play 购买令牌');
  // The order may be a renewal or a historic term of a switched plan.
  // Require the order's actual purchase token, never the newest wallet token.
  const data = orderSchema.parse(await publisher('orders/' + encode(orderId)));
  const row = tokens.find((t) => t.digest === digest(data.purchaseToken));
  check(
    row && decrypt(row) === data.purchaseToken && data.orderId === orderId,
    'Play order is not bound to an authorized token',
  );
  const actor = { userId: target.wallet, accountToken: row.holder };
  const ctx = { token: data.purchaseToken, recurring: !!source, actor };
  validateOrder(ctx, orderId, data);
  const fact = facts(ctx, data, row.holder, row.live);
  check(fact.productId === row.product, 'Play payment product mismatch');
  fact.source = row.source ?? undefined;
  await settleStore(fact, actor);
  if (!row.finalized || (source && (!row.expires || +row.expires > Date.now() - 60 * 86400000)))
    await processPlay(ctx);
  return verified('Play 订单与退款已核实，已同步可查询的订阅状态');
}

const voidPage = z.object({
  voidedPurchases: z
    .array(z.object({ orderId: id, purchaseToken: id, voidedTimeMillis: id.optional() }))
    .optional(),
  tokenPagination: z.object({ nextPageToken: id.optional() }).optional(),
});
export async function scanGoogle(from: Date, to: Date): Promise<Tally> {
  const tally = { checked: 0, issues: 0 };
  const cursors = new Set<string>();
  const params = new URLSearchParams({
    startTime: String(+from),
    endTime: String(+to),
    type: '1',
    includeQuantityBasedPartialRefund: 'true',
    maxResults: '1000',
  });
  for (;;) {
    const page = voidPage.parse(await publisher('purchases/voidedpurchases?' + params.toString()));
    for (const item of page.voidedPurchases ?? []) {
      const { orderId, purchaseToken: token } = item;
      await inspectChannel(tally, 'google', orderId, async () => {
        const known = await prior(token);
        const recurring = known
          ? !!known.source
          : !!orderSchema.parse(await publisher('orders/' + encode(orderId))).lineItems[0]
              .subscriptionDetails;
        await submitPlay({
          token,
          orderId,
          recurring,
          voided: true,
          message: 'voided:' + orderId + ':' + (item.voidedTimeMillis ?? ''),
        });
      });
    }
    const next = page.tokenPagination?.nextPageToken;
    if (!next) break;
    check(!cursors.has(next), 'Invalid Google Play voided order cursor');
    cursors.add(next);
    params.set('token', next);
  }
  return tally;
}
