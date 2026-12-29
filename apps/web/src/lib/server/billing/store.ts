import 'server-only';
import { orderHistory } from './order-history';
import { abandonPayment } from './orders';
import { z } from 'zod';
import { billingEnabled, type BillingSnapshot, type Platform } from '@/api-client/billing';
import { BillingError, freeMobileAI } from './config';
import { guestHash } from './charging';
import { catalog, quote, type Client } from './catalog';
import { lockWallet, welcome, operation, getConfig, history, transact } from './ledger';
import { tasks, mergeGuest, invite, exchange } from './rewards';
import { paymentStatus, requireProvider } from './payments-common';
import { checkout, portal, syncPurchases, verifyStore } from './payments';
import { checkoutEvent, paywallViewEvent } from '../appsflyer-events';

const requestSchema = z.object({
  op: z.enum([
    'snapshot',
    'history',
    'orders',
    'checkout',
    'createOrder',
    'abandonPayment',
    'portal',
    'verify',
    'restore',
    'view',
    'select',
    'exchange',
    'claim',
    'linkGuest',
    'invite',
  ]),
  platform: z.enum(['ios', 'android', 'web']).default('web'),
  build: z.int().min(0).default(0),
  country: z.string().max(3).default(''),
  trigger: z.enum(['store', 'manual', 'insufficient', 'membership', 'low']).default('store'),
  action: z.string().default(''),
  key: z.string().min(8).max(160).optional(),
  version: z.int().min(0).optional(),
  sku: z.string().default(''),
  code: z.string().default(''),
  task: z.string().default(''),
  cursor: z.string().default(''),
  wallId: z.string().default(''),
  variant: z.string().default(''),
});
export async function store(
  request: Request,
  id: string,
  sessionPlatform: Platform | null,
  body: unknown,
) {
  const q = requestSchema.parse(body);
  const { platform, op } = q;
  // Only a mobile guest can lack a session. Signed-in users must match their session's platform.
  if (sessionPlatform === null ? platform === 'web' : platform !== sessionPlatform)
    throw new BillingError('platform', '请使用当前平台的支付渠道', 403);
  const mobile = platform !== 'web';
  if (op === 'orders') return transact((tx) => orderHistory(tx, id, body));
  const guest = id.startsWith('guest:');
  if (guest && ['invite', 'claim', 'exchange', 'linkGuest'].includes(op))
    throw new BillingError('login_required', '需要先登录', 401);
  const client: Client = {
    platform,
    build: q.build,
    country: q.country.toUpperCase(),
    trigger: q.trigger,
    action: q.action,
  };
  if (
    op === 'checkout' ||
    op === 'createOrder' ||
    op === 'portal' ||
    op === 'restore' ||
    op === 'verify'
  ) {
    requireProvider(platform);
    if (op === 'portal') {
      if (mobile) throw new BillingError('manage_in_store', '请在商店管理订阅');
      return { url: await portal(id, client) };
    }
    if (op === 'restore' || op === 'verify') {
      const profile = await transact((tx) => lockWallet(tx, id));
      if (op === 'verify') {
        const { receipt, orderId } = z
          .object({
            orderId: z.uuid().optional(),
            receipt: z.object({
              paymentId: z.uuid().optional(),
              productId: z.string().min(1),
              transactionId: z.string().optional(),
              purchaseToken: z.string().optional(),
              signedTransaction: z.string().optional(),
            }),
          })
          .parse(body);
        if (orderId) {
          const [payment] = await transact(
            (tx) =>
              tx.$queryRaw<
                { id: string }[]
              >`SELECT p.id FROM billing_payment p JOIN billing_order o ON p.order_id=o.id AND p.wallet=o.wallet WHERE p.wallet=${id} AND o.id=${orderId} AND o.platform=${platform} AND p.deleted_at IS NULL AND (${!receipt.paymentId} OR p.id=${receipt.paymentId ?? ''}) ORDER BY p.at DESC LIMIT 1`,
          );
          if (!payment) throw new BillingError('invalid_receipt', '支付记录与订单不一致', 409);
          receipt.paymentId = payment.id;
        }
        await verifyStore(id, profile.accountToken, platform, receipt);
      } else await syncPurchases(id, profile.accountToken, platform);
    } else {
      if ((op === 'createOrder') !== mobile || !q.key)
        throw new BillingError('payment_request', '请重新选择商品');
      const key = q.key;
      const { offer, paymentId, orderId } = await transact(async (tx) => {
        const p = await lockWallet(tx, id);
        const { version, config } = await getConfig(tx);
        if (q.version !== version)
          throw new BillingError('repriced', '价格已更新，请重新选择商品', 409);
        const order = await quote(tx, p, config, version, client, q.sku, key);
        if (mobile) await checkoutEvent(tx, id, platform, order.orderId, order.offer);
        return order;
      });
      if (mobile) return { orderId, paymentId };
      return {
        orderId,
        paymentId,
        url: await checkout(
          id,
          {
            ...offer,
            bonusLimit: { firstPurchase: false, times: 0, days: 0 },
            mappings: [offer.mapping],
          },
          key,
          paymentId,
        ),
      };
    }
  }
  return transact(async (tx) => {
    const { config, version } = await getConfig(tx);
    const active = billingEnabled(config, platform);
    if (
      !active &&
      op !== 'snapshot' &&
      op !== 'history' &&
      op !== 'restore' &&
      op !== 'abandonPayment' &&
      op !== 'verify'
    )
      throw new BillingError('disabled', '暂未开启', 403);
    const p = await lockWallet(tx, id);
    if (op === 'abandonPayment') {
      // Releasing native UI reservations never annuls a paid receipt.
      if (mobile && q.key) await abandonPayment(tx, id, q.key, platform);
      return { ok: true };
    }
    let claim = '';
    if (['invite', 'claim', 'exchange', 'linkGuest'].includes(op)) {
      if (!q.key) throw new BillingError('missing_key', '缺少操作标识');
      const key = 'user:' + q.key;
      if (await operation(tx, id, key, op, id, op, { code: q.code, task: q.task })) {
        if (op === 'invite') await invite(tx, p, config, q.code.trim());
        if (op === 'exchange') await exchange(tx, id, key);
        if (op === 'claim') claim = z.string().min(1).parse(q.task);
        if (op === 'linkGuest') await mergeGuest(tx, await lockWallet(tx, guestHash(request)), p);
      }
    }
    await welcome(tx, p, config, active);
    const visibleTasks = await tasks(tx, p, config, claim, active);
    const screen = await catalog(tx, p, config, client);
    if (op === 'select' || op === 'view') {
      if (
        q.version === version &&
        q.wallId === screen.wallId &&
        q.variant === screen.wall?.id &&
        (op === 'view' || screen.offers.some((o) => o.sku === q.sku))
      ) {
        await tx.$executeRaw`INSERT INTO billing_exposure(wallet,version,wall,variant,kind,sku) VALUES(${id},${version},${q.wallId},${q.variant},${op},${op === 'view' ? '' : q.sku}) ON CONFLICT DO NOTHING`;
        if (op === 'view' && mobile)
          await paywallViewEvent(tx, id, platform, version, q.wallId, q.variant, q.trigger);
      }
      return { ok: true };
    }
    const status = paymentStatus();
    const payments = platform === 'web' ? status.stripe : status[platform];
    const snapshot: BillingSnapshot = {
      ...screen,
      userId: id,
      enabled: active,
      platform,
      version,
      accountToken: mobile ? p.accountToken : '',
      accountTokens: mobile
        ? (
            await tx.$queryRaw<
              { account_token: string }[]
            >`SELECT account_token FROM billing_identity WHERE wallet=${id} AND original<>${id}`
          ).map((t) => t.account_token)
        : undefined,
      payments: active && payments,
      portal: status.stripe && screen.member?.platform === 'web',
      inviteCode: guest ? '' : p.invite,
      invited: !!p.invited_by,
      tasks: visibleTasks,
      actions: config.actions.map((a) =>
        freeMobileAI(config, platform, id, a.id)
          ? {
              ...a,
              freeAI: true,
              guest: true,
              enabled: true,
              memberOnly: false,
              price: 0,
              reserveCredits: 0,
              freeCount: 0,
            }
          : a,
      ),
      ...(await history(tx, id, q.cursor)),
      serverTime: new Date().toISOString(),
    };
    return snapshot;
  });
}
