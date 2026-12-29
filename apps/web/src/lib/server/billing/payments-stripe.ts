import 'server-only';
import { createHash } from 'node:crypto';
import Stripe from 'stripe';
import type { BillingProduct, Mapping, PurchaseEvent } from '@/api-client/billing';
import { database } from '@/prisma/database';
import { BillingError } from './config';
import { getConfig, lockWallet, transact, type Tx } from './ledger';
import { catalog, type Client } from './catalog';
import { logException } from '@/logger';
import {
  inspectChannel,
  pending,
  verified,
  unavailable,
  type Target,
  type Tally,
} from './payments-evidence';
import {
  BadSignature,
  check,
  mappingFor,
  recordPayment,
  requireEnvironment,
  requireProvider,
  trackTransaction,
  webhook,
} from './payments-common';

function gateway() {
  requireProvider('web');
  const key = process.env.STRIPE_SECRET_KEY!.trim();
  return { api: new Stripe(key), live: /^(sk|rk)_live_/.test(key) };
}
type Gateway = ReturnType<typeof gateway>;
function returnUrl() {
  const url = new URL(process.env.APP_ORIGIN!.trim());
  check(
    !url.username &&
      !url.password &&
      (url.protocol === 'https:' ||
        (url.protocol === 'http:' && ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname))),
    'Stripe requires a trusted application origin',
  );
  return url.origin + '/me/billing';
}
function id(value: string | { id: string } | null | undefined) {
  return typeof value === 'string' ? value : value?.id;
}
async function customerFor(userId: string, { api, live }: Gateway, create: boolean) {
  const { config } = await getConfig();
  requireEnvironment(config, userId, live);
  const [prior] = await database.$queryRaw<
    { customer: string }[]
  >`SELECT customer FROM billing_stripe_customers
    WHERE user_id=${userId} AND live=${live}`;
  if (prior) return prior.customer;
  if (!create)
    throw new BillingError('no_stripe_customer', 'No Stripe purchases on this account', 404);
  const customer = await api.customers.create(
    { metadata: { byPage: '1' } },
    { idempotencyKey: 'bypage:customer:' + userId },
  );
  check(customer.livemode === live, 'Stripe customer environment mismatch');
  const [row] = await database.$queryRaw<
    { customer: string }[]
  >`INSERT INTO billing_stripe_customers(user_id,live,customer)
    VALUES (${userId},${live},${customer.id}) ON CONFLICT(user_id, live)
    DO UPDATE SET customer=billing_stripe_customers.customer RETURNING customer`;
  return row.customer;
}
type Checkout = {
  id: string;
  payment_id: string;
  created: Date;
  user_id: string;
  checkout_key: string;
  customer: string;
  price: string;
  sku: string;
  live: boolean;
  amount: bigint;
  currency: string;
  period: BillingProduct['period'];
  session_id: string | null;
  subscription_id: string | null;
};

function verifyPrice(
  price: Stripe.Price,
  live: boolean,
  period: BillingProduct['period'],
  amount: number,
  currency: string,
) {
  const recurring = price.recurring;
  check(
    price.livemode === live &&
      price.billing_scheme === 'per_unit' &&
      !price.custom_unit_amount &&
      !price.transform_quantity &&
      price.currency.toUpperCase() === currency &&
      amount > 0 &&
      price.unit_amount === amount &&
      (period === 'once'
        ? price.type === 'one_time'
        : price.type === 'recurring' &&
          recurring?.interval === period &&
          recurring.interval_count === 1 &&
          recurring.usage_type === 'licensed'),
    'Stripe Price does not match configured settlement terms',
  );
}

export async function checkout(
  userId: string,
  product: BillingProduct & { mapping: Mapping },
  key: string,
  paymentId: string,
): Promise<string> {
  const g = gateway();
  const { api, live } = g;
  const { mapping, period, sku } = product;
  check(
    mapping.platform === 'web' && mapping.productId.startsWith('price_'),
    'Invalid Stripe mapping',
  );
  const price = await api.prices.retrieve(mapping.productId);
  check(price.active, 'Inactive Stripe Price');
  verifyPrice(price, live, period, mapping.amountMinor, mapping.currency);
  const customer = await customerFor(userId, g, true);
  // Persist the quote before contacting Checkout. A timeout retry reuses the
  // same order ID and provider idempotency key, including across instances.
  const [row] = await database.$queryRaw<Checkout[]>`INSERT INTO billing_stripe_checkouts
    (id,payment_id,user_id,checkout_key,live,customer,price,sku,amount,currency,period,created)
    SELECT o.id,p.id,o.wallet,o.key,${live},${customer},${price.id},o.sku,p.amount,upper(p.currency),${period},p.at
    FROM billing_order o JOIN billing_payment p ON p.order_id=o.id AND p.wallet=o.wallet
    WHERE o.wallet=${userId} AND o.key=${key} AND o.sku=${sku} AND o.platform='web'
      AND NOT o.paid AND o.status='PENDING' AND p.status='PENDING' AND o.quantity=1
      AND p.id=${paymentId} AND p.gateway='STRIPE'
      AND p.amount=o.amount AND upper(o.currency)=upper(p.currency)
      AND p.expires>now() AND o.expires>now() AND o.offer->'mapping'->>'productId'=${price.id}
    ON CONFLICT (payment_id) DO UPDATE SET id=billing_stripe_checkouts.id RETURNING *`;
  check(
    row &&
      row.payment_id === paymentId &&
      row.checkout_key === key &&
      row.user_id === userId &&
      row.live === live &&
      row.sku === sku &&
      row.customer === customer &&
      row.price === price.id &&
      row.period === period &&
      Number(row.amount) === mapping.amountMinor &&
      row.currency === mapping.currency,
    'Checkout key already used with a different quote',
  );
  return transact(async (tx) => {
    // A concurrent deletion takes FOR UPDATE on User before checking Stripe.
    // Keep a shared row lock until Checkout has been registered on both sides.
    const users = await tx.$queryRaw<
      { id: string }[]
    >`SELECT id FROM "User" WHERE id=${userId} FOR KEY SHARE`;
    check(users.length === 1, 'The billing account was removed');
    const [ready] = await tx.$queryRaw<{ id: string }[]>`SELECT p.id
    FROM billing_payment p JOIN billing_order o ON p.order_id=o.id AND p.wallet=o.wallet
    WHERE o.id=${row.id} AND p.id=${paymentId} AND o.status='PENDING' AND p.status='PENDING'
      AND o.expires>now() AND p.expires>now() AND o.deleted_at IS NULL AND p.deleted_at IS NULL FOR UPDATE OF o,p`;
    if (!ready)
      throw new BillingError('checkout_expired', 'The order is no longer open for payment', 409);
    const metadata = { byPageOrder: row.id, byPagePayment: row.payment_id };
    const expires = Math.floor(row.created.getTime() / 1000) + 31 * 60;
    if (!row.session_id && expires < Date.now() / 1000 + 1800)
      throw new BillingError('checkout_expired', 'Payment link expired', 409);
    const session = row.session_id
      ? await api.checkout.sessions.retrieve(row.session_id)
      : await api.checkout.sessions.create(
          {
            customer,
            client_reference_id: row.id,
            metadata,
            expires_at: expires,
            mode: period === 'once' ? 'payment' : 'subscription',
            ...(period === 'once'
              ? { payment_intent_data: { metadata } }
              : { subscription_data: { metadata } }),
            adaptive_pricing: { enabled: false },
            currency: price.currency,
            line_items: [{ price: price.id, quantity: 1 }],
            success_url: returnUrl() + '?checkout=success',
            cancel_url: returnUrl() + '?checkout=cancel',
          },
          { idempotencyKey: 'bypage:checkout:' + row.payment_id },
        );
    check(
      session.livemode === live &&
        session.client_reference_id === row.id &&
        id(session.customer) === customer &&
        session.currency === price.currency &&
        session.amount_total === mapping.amountMinor,
      'Stripe Checkout quote mismatch',
    );
    const saved = await tx.$executeRaw`UPDATE billing_stripe_checkouts SET session_id=${session.id}
    WHERE payment_id=${row.payment_id} AND (session_id IS NULL OR session_id=${session.id})`;
    check(saved === 1, 'Stripe checkout was concurrently replaced');
    if (!session.url || session.status !== 'open')
      throw new BillingError('checkout_closed', 'Checkout already closed', 409);
    return session.url;
  });
}

// Called by account deletion after it has locked User and authenticated the
// acting session. It is safe to retry even after the surrounding SQL rolls back.
export async function closeStripeAccount(tx: Tx, userId: string) {
  const customers = await tx.$queryRaw<{ live: boolean; customer: string }[]>`SELECT live,customer
    FROM billing_stripe_customers WHERE user_id=${userId} FOR UPDATE`;
  if (!customers.length) return;
  const key = process.env.STRIPE_SECRET_KEY?.trim();
  check(
    key && /^(sk|rk)_(live|test)_/.test(key),
    'Missing Stripe credentials for account deletion',
  );
  const live = /^(sk|rk)_live_/.test(key);
  const api = new Stripe(key);
  for (const binding of customers) {
    if (!binding.live && live) continue; // The production key cannot touch test customers.
    check(binding.live === live, 'Cannot close a live Stripe customer with test credentials');
    const customer = await api.customers.retrieve(binding.customer);
    if (customer.deleted) continue;
    check(
      customer.livemode === live && customer.metadata.byPage === '1',
      'Unrecognized Stripe customer',
    );
    const orders = await tx.$queryRaw<Checkout[]>`SELECT * FROM billing_stripe_checkouts
      WHERE user_id=${userId} AND live=${live} AND customer=${customer.id}`;
    const owned = new Map(orders.map((order) => [order.payment_id, order]));
    // List open sessions as well as persisted bindings. The external create
    // may have succeeded even if its response never reached this service.
    for await (const s of api.checkout.sessions.list({
      customer: customer.id,
      status: 'open',
      limit: 100,
    })) {
      const order = owned.get(s.metadata?.byPagePayment ?? '');
      if (!order) continue;
      check(
        s.livemode === live &&
          id(s.customer) === customer.id &&
          s.client_reference_id === order.id &&
          s.metadata?.byPageOrder === order.id &&
          (!order.session_id || order.session_id === s.id),
        'Stripe session ownership mismatch during account deletion',
      );
      try {
        await api.checkout.sessions.expire(s.id);
      } catch (error) {
        logException('billing.stripe.closeCheckout', error, { userId, session: s.id });
        const status = (await api.checkout.sessions.retrieve(s.id)).status;
        if (status !== 'expired' && status !== 'complete') throw error;
      }
    }
    // A session may have completed while it was being expired. Query
    // subscriptions after closing checkout, without relying on webhook state.
    for await (const sub of api.subscriptions.list({
      customer: customer.id,
      status: 'all',
      limit: 100,
    })) {
      const order = owned.get(sub.metadata.byPagePayment);
      if (!order || sub.status === 'canceled' || sub.status === 'incomplete_expired') continue;
      check(
        order.period !== 'once' &&
          sub.metadata.byPageOrder === order.id &&
          sub.livemode === live &&
          id(sub.customer) === customer.id &&
          (!order.subscription_id || order.subscription_id === sub.id),
        'Stripe subscription owner mismatch',
      );
      if (!order.subscription_id) {
        const sessions = await api.checkout.sessions.list({ subscription: sub.id, limit: 2 });
        check(
          !sessions.has_more &&
            sessions.data.length === 1 &&
            id(sessions.data[0].customer) === customer.id &&
            sessions.data[0].client_reference_id === order.id &&
            sessions.data[0].metadata?.byPageOrder === order.id,
          'Stripe subscription was not created through this account',
        );
      }
      try {
        const closed = await api.subscriptions.cancel(sub.id, {
          invoice_now: false,
          prorate: false,
        });
        check(closed.status === 'canceled', 'Stripe subscription cancellation did not complete');
      } catch (error) {
        logException('billing.stripe.closeSubscription', error, { userId, subscription: sub.id });
        const status = (await api.subscriptions.retrieve(sub.id)).status;
        if (status !== 'canceled' && status !== 'incomplete_expired') throw error;
      }
    }
  }
}

// Restrict changes in a private portal session to the same offer rules as
// checkout. Cancellation and payment method edits remain available even when
// new sales are disabled, the old price was retired or a price is unavailable.
async function portalOptions(g: Gateway, userId: string, client?: Client) {
  const selection = await transact(async (tx) => {
    const profile = await lockWallet(tx, userId);
    const { config } = await getConfig(tx);
    const { member, offers } = await catalog(
      tx,
      profile,
      config,
      client ?? { platform: 'web', trigger: 'membership', build: 0, country: '', action: '' },
      true,
    );
    const [sub] = await tx.$queryRaw<{ source: string }[]>`SELECT source FROM billing_subscription
      WHERE platform='web' AND wallet=${userId} AND ends>now() AND sku=${member?.sku ?? ''}
      ORDER BY starts DESC LIMIT 1`;
    if (
      !member?.group ||
      member.platform !== 'web' ||
      !sub?.source.startsWith(g.live ? 'live:' : 'sandbox:')
    )
      return [];
    return offers.filter(
      (p) =>
        p.kind === 'subscription' &&
        p.mapping.platform === 'web' &&
        p.group === member.group &&
        p.period === member.period &&
        p.rank !== member.rank &&
        (member.changeTo === null || member.changeTo.includes(p.sku)),
    );
  });
  const products = new Map<string, string[]>();
  for (const target of selection) {
    const { mapping } = target;
    const price = await g.api.prices.retrieve(mapping.productId);
    verifyPrice(price, g.live, target.period, mapping.amountMinor, mapping.currency);
    if (!price.active) continue;
    const product = id(price.product)!;
    products.set(product, [...(products.get(product) ?? []), price.id]);
  }
  // Stripe accepts up to 10 products per portal configuration. Never offer an
  // incomplete list or a wider default catalog when that constraint is hit.
  check(products.size <= 10, 'Stripe Portal limits subscription updates to 10 products');
  return [...products]
    .map(([product, prices]) => ({ product, prices: prices.sort() }))
    .sort((a, b) => a.product.localeCompare(b.product));
}

async function portalConfig(g: Gateway, products: { product: string; prices: string[] }[]) {
  const options: Stripe.BillingPortal.ConfigurationCreateParams = {
    name: 'ByPage subscriptions',
    features: {
      browser_binding: { enabled: true },
      invoice_history: { enabled: true },
      payment_method_update: { enabled: true },
      subscription_cancel: { enabled: true, mode: 'at_period_end', proration_behavior: 'none' },
      subscription_update: products.length
        ? {
            enabled: true,
            products,
            default_allowed_updates: ['price'],
            billing_cycle_anchor: 'unchanged',
            proration_behavior: 'none',
          }
        : { enabled: false },
    },
  };
  const key = createHash('sha256').update(JSON.stringify(options)).digest('hex');
  const [prior] = await database.$queryRaw<
    { configuration: string }[]
  >`SELECT configuration FROM billing_stripe_portals
    WHERE live=${g.live} AND fingerprint=${key}`;
  if (prior) return prior.configuration;
  const config = await g.api.billingPortal.configurations.create(options, {
    idempotencyKey: 'bypage:portal:' + key,
  });
  check(config.livemode === g.live && config.active, 'Inactive Stripe portal configuration');
  await database.$executeRaw`INSERT INTO billing_stripe_portals(live,fingerprint,configuration)
    VALUES(${g.live},${key},${config.id}) ON CONFLICT DO NOTHING`;
  return config.id;
}

export async function portal(userId: string, client?: Client): Promise<string> {
  const g = gateway();
  const customer = await customerFor(userId, g, false);
  let configuration: string;
  try {
    configuration = await portalConfig(g, await portalOptions(g, userId, client));
  } catch (error) {
    logException('billing.stripe.changeOptions', error, { userId, customer });
    configuration = await portalConfig(g, []);
  }
  const session = await g.api.billingPortal.sessions.create({
    customer,
    configuration,
    return_url: returnUrl(),
  });
  check(
    session.livemode === g.live && session.customer === customer,
    'Stripe portal customer mismatch',
  );
  return session.url;
}

async function orderFor(
  g: Gateway,
  metadata: Stripe.Metadata | undefined | null,
  customer?: string,
) {
  if (!metadata?.byPageOrder) return;
  check(metadata.byPagePayment, 'Missing Stripe payment identity');
  const [row] = await database.$queryRaw<Checkout[]>`SELECT * FROM billing_stripe_checkouts
    WHERE id=${metadata.byPageOrder} AND payment_id=${metadata.byPagePayment}`;
  check(
    row && row.live === g.live && row.customer === customer,
    'Unknown Stripe order or customer mismatch',
  );
  return row;
}

async function bindSession(g: Gateway, row: Checkout, session: Stripe.Checkout.Session) {
  check(
    session.livemode === g.live &&
      row.live === g.live &&
      session.metadata?.byPageOrder === row.id &&
      session.metadata.byPagePayment === row.payment_id &&
      session.client_reference_id === row.id &&
      id(session.customer) === row.customer &&
      (!row.session_id || row.session_id === session.id) &&
      session.currency?.toUpperCase() === row.currency &&
      session.amount_total === Number(row.amount) &&
      session.mode === (row.period === 'once' ? 'payment' : 'subscription'),
    'Mismatched Checkout identity',
  );
  if (row.session_id) return;
  const saved =
    await database.$executeRaw`UPDATE billing_stripe_checkouts SET session_id=${session.id}
    WHERE id=${row.id} AND payment_id=${row.payment_id} AND (session_id IS NULL OR session_id=${session.id})`;
  check(saved === 1, 'Concurrent Checkout registration conflict');
  row.session_id = session.id;
}

// Stripe may have accepted create() just before the application lost its response.
// Recover only via both private references and the customer bound to this payment.
async function locateSession(g: Gateway, row: Checkout) {
  if (row.session_id) {
    const session = await g.api.checkout.sessions.retrieve(row.session_id);
    await bindSession(g, row, session);
    return session;
  }
  for await (const session of g.api.checkout.sessions.list({
    customer: row.customer,
    limit: 100,
    created: {
      gte: Math.floor(+row.created / 1000) - 60,
      lte: Math.ceil(+row.created / 1000) + 32 * 60,
    },
  })) {
    if (session.metadata?.byPagePayment === row.payment_id) {
      await bindSession(g, row, session);
      return session;
    }
  }
}

type Charge = {
  payment: string;
  price: string;
  amount: number;
  currency: string;
  occurredAt: Date;
  subscription?: Stripe.Subscription;
  start?: Date;
  end?: Date;
  initial: boolean;
};
type Notice = { delivery: string; at: Date };

async function settle(g: Gateway, row: Checkout, charge: Charge, notice: Notice) {
  const { payment, subscription, amount, currency, start, end, occurredAt } = charge;
  trackTransaction((g.live ? 'live:' : 'sandbox:') + payment, row.payment_id);
  if (subscription && !row.subscription_id) {
    const session = await locateSession(g, row);
    check(session, 'Stripe checkout was never issued');
    check(
      session.livemode === g.live &&
        session.mode === 'subscription' &&
        session.client_reference_id === row.id &&
        session.metadata?.byPageOrder === row.id &&
        session.metadata.byPagePayment === row.payment_id &&
        id(session.customer) === row.customer &&
        id(session.subscription) === subscription.id,
      'Subscription not created by this checkout',
    );
  }
  const intent = await g.api.paymentIntents.retrieve(payment, { expand: ['latest_charge'] });
  const captured = intent.latest_charge;
  check(
    (subscription ||
      (intent.metadata.byPageOrder === row.id &&
        intent.metadata.byPagePayment === row.payment_id)) &&
      intent.livemode === g.live &&
      intent.status === 'succeeded' &&
      id(intent.customer) === row.customer &&
      intent.amount_received === amount &&
      intent.currency.toUpperCase() === currency &&
      captured &&
      typeof captured !== 'string' &&
      captured.livemode === g.live &&
      captured.paid &&
      captured.captured &&
      captured.status === 'succeeded' &&
      captured.amount_captured === amount &&
      captured.currency === intent.currency &&
      id(captured.payment_intent) === payment &&
      id(captured.customer) === row.customer,
    'Stripe PaymentIntent does not match captured charge',
  );
  let refunded = 0;
  if (captured.amount_refunded > 0) {
    for await (const refund of g.api.refunds.list({ charge: captured.id, limit: 100 })) {
      if (refund.status !== 'succeeded') continue;
      check(
        id(refund.charge) === captured.id && refund.currency === captured.currency,
        'Mismatched Stripe refund',
      );
      refunded += refund.amount;
    }
    check(refunded <= amount, 'Stripe refund exceeds paid amount');
  }
  const prefix = g.live ? 'live:' : 'sandbox:';
  const transaction = prefix + payment;
  const subscriptionId = subscription ? prefix + subscription.id : undefined;
  await transact(async (tx) => {
    const userId = row.user_id;
    await lockWallet(tx, userId);
    const { config } = await getConfig(tx);
    requireEnvironment(config, userId, g.live);
    const { product, mapping } = mappingFor(config, 'web', charge.price);
    const original = row.price === charge.price;
    check(
      (original
        ? row.sku === product.sku && row.currency === currency && Number(row.amount) === amount
        : !charge.initial && mapping.currency === currency && mapping.amountMinor === amount) &&
        product.kind === (subscription ? 'subscription' : 'pack'),
      'Stripe order amount, currency, or product mismatch',
    );
    if (subscription) {
      const bound =
        await tx.$executeRaw`UPDATE billing_stripe_checkouts SET subscription_id=${subscription.id}
        WHERE payment_id=${row.payment_id} AND (subscription_id IS NULL OR subscription_id=${subscription.id})`;
      check(bound === 1, 'Stripe subscription linked to another checkout');
    }
    const base: PurchaseEvent = {
      userId,
      platform: 'web',
      eventId: transaction + ':settled',
      type: subscription ? 'renew' : 'pack',
      transaction,
      subscriptionId,
      sku: product.sku,
      paymentId: row.payment_id,
      productId: charge.price,
      amountMinor: amount,
      currency,
      occurredAt: subscription ? occurredAt : new Date(captured.created * 1000),
      start,
      end,
      checkoutKey: charge.initial ? row.checkout_key : undefined,
    };
    await recordPayment(tx, row.customer, base);
    // A fresh provider read can already show a refund or a canceled subscription
    // even if Stripe has yet to deliver the original success notification.
    if (subscription && end && start) {
      const item = subscription.items.data[0];
      if (
        item &&
        item.current_period_start * 1000 === +start &&
        subscription.items.data.length === 1
      ) {
        const closed =
          subscription.status === 'canceled' || subscription.status === 'incomplete_expired';
        const cancel = subscription.cancel_at_period_end || !!subscription.cancel_at;
        const type = closed ? 'expire' : cancel ? 'cancel' : 'resume';
        const expiry = closed
          ? new Date(
              (subscription.ended_at ?? subscription.canceled_at ?? Math.floor(+notice.at / 1000)) *
                1000,
            )
          : end;
        await recordPayment(tx, row.customer, {
          ...base,
          type,
          end: expiry,
          occurredAt: notice.at,
          eventId: transaction + ':' + notice.delivery + ':' + type,
        });
      }
    }
    if (refunded > 0)
      await recordPayment(tx, row.customer, {
        ...base,
        type: 'refund',
        occurredAt: new Date(),
        eventId: transaction + ':refunded:' + refunded,
        cumulative: true,
        refundedMinor: refunded,
        fullRefund: refunded === amount,
      });
  });
}

async function invoicePaid(
  g: Gateway,
  invoiceId: string,
  notice: Notice,
  expectedUser?: string,
  requireInitial = false,
): Promise<string | undefined> {
  const invoice = await g.api.invoices.retrieve(invoiceId);
  const info = invoice.parent?.subscription_details;
  if (!info || invoice.status !== 'paid') return;
  const row = await orderFor(g, info.metadata, id(invoice.customer));
  if (!row) return;
  check(
    (!expectedUser || row.user_id === expectedUser) &&
      invoice.livemode === g.live &&
      invoice.lines.data.length === 1 &&
      !invoice.lines.has_more &&
      row.period !== 'once',
    'Unexpected Stripe subscription invoice scope or multiple invoice lines',
  );
  const item = invoice.lines.data[0];
  const sub = await g.api.subscriptions.retrieve(id(info.subscription)!);
  const price = id(item.pricing?.price_details?.price);
  const initial = invoice.billing_reason === 'subscription_create';
  check(!requireInitial || initial, 'Stripe initial payment has no creation invoice');
  const amount = invoice.amount_paid;
  const currency = invoice.currency.toUpperCase();
  check(
    price &&
      item.quantity === 1 &&
      !item.parent?.subscription_item_details?.proration &&
      id(item.subscription) === sub.id &&
      sub.livemode === g.live &&
      id(sub.customer) === row.customer &&
      sub.metadata.byPageOrder === row.id &&
      sub.metadata.byPagePayment === row.payment_id &&
      item.currency === invoice.currency &&
      amount > 0 &&
      invoice.total === amount &&
      invoice.amount_due === amount &&
      item.amount === amount &&
      item.period.end > item.period.start &&
      invoice.status_transitions.paid_at,
    'Stripe invoice amount, duration or subscription binding mismatch',
  );
  if (!initial && !row.subscription_id) {
    const session = await locateSession(g, row);
    const first = id(session?.invoice);
    check(
      session?.payment_status === 'paid' &&
        id(session.subscription) === sub.id &&
        first &&
        first !== invoiceId,
      'Stripe renewal missing the original paid session',
    );
    check(
      await invoicePaid(g, first, notice, row.user_id, true),
      'Stripe original invoice not settled',
    );
  }
  const payments = await g.api.invoicePayments.list({ invoice: invoiceId, status: 'paid' });
  const payment = payments.data[0];
  const intent = id(payment?.payment.payment_intent);
  check(
    !payments.has_more &&
      payments.data.length === 1 &&
      intent &&
      payment.amount_paid === amount &&
      payment.currency === invoice.currency &&
      payment.livemode === g.live,
    'Unexpected Stripe invoice payment',
  );
  const { product } = mappingFor((await getConfig()).config, 'web', price);
  verifyPrice(await g.api.prices.retrieve(price), g.live, product.period, amount, currency);
  await settle(
    g,
    row,
    {
      payment: intent,
      subscription: sub,
      amount,
      currency,
      price,
      initial,
      occurredAt: new Date(invoice.status_transitions.paid_at * 1000),
      start: new Date(item.period.start * 1000),
      end: new Date(item.period.end * 1000),
    },
    notice,
  );
  return intent;
}

async function complete(g: Gateway, sessionId: string, notice: Notice, expectedUser?: string) {
  const session = await g.api.checkout.sessions.retrieve(sessionId, { expand: ['line_items'] });
  const row = await orderFor(g, session.metadata, id(session.customer));
  if (!row || session.status !== 'complete' || session.payment_status !== 'paid') return;
  const lines = session.line_items;
  const item = lines?.data[0];
  check(
    (!expectedUser || expectedUser === row.user_id) &&
      session.livemode === g.live &&
      (!row.session_id || row.session_id === session.id) &&
      session.client_reference_id === row.id &&
      lines &&
      !lines.has_more &&
      lines.data.length === 1 &&
      item &&
      item.quantity === 1 &&
      id(item.price) === row.price &&
      session.currency?.toUpperCase() === row.currency &&
      session.amount_total === Number(row.amount) &&
      item.amount_total === session.amount_total,
    'Stripe session not bound to the expected order',
  );
  await bindSession(g, row, session);
  if (row.period !== 'once') {
    const invoice = id(session.invoice);
    check(session.mode === 'subscription' && invoice, 'Missing subscription invoice');
    return invoicePaid(g, invoice, notice, row.user_id, true);
  }
  const payment = id(session.payment_intent);
  check(session.mode === 'payment' && payment, 'Missing payment intent');
  await settle(
    g,
    row,
    {
      payment,
      price: row.price,
      amount: Number(row.amount),
      currency: row.currency,
      occurredAt: notice.at,
      initial: true,
    },
    notice,
  );
  return payment;
}

async function reconcileIntent(g: Gateway, intent: string, notice: Notice) {
  const links = await g.api.invoicePayments.list({
    payment: { type: 'payment_intent', payment_intent: intent },
    status: 'paid',
  });
  if (links.data.length) {
    check(!links.has_more && links.data.length === 1, 'Ambiguous invoice payment');
    await invoicePaid(g, id(links.data[0].invoice)!, notice);
    return;
  }
  const sessions = await g.api.checkout.sessions.list({ payment_intent: intent });
  if (sessions.data.length) {
    check(!sessions.has_more && sessions.data.length === 1, 'Ambiguous checkout session');
    await complete(g, sessions.data[0].id, notice);
  }
}

export const stripeWebhook = webhook('stripe', async (request, body, context) => {
  const g = gateway();
  let event: Stripe.Event;
  try {
    event = g.api.webhooks.constructEvent(
      body,
      request.headers.get('stripe-signature') ?? '',
      process.env.STRIPE_WEBHOOK_SECRET!.trim(),
    );
  } catch (cause) {
    throw new BadSignature('Invalid Stripe webhook', { cause });
  }
  check(event.livemode === g.live && !event.account, 'Unsupported Stripe account or mode');
  const object = event.data.object;
  const meta = 'metadata' in object ? object.metadata : undefined;
  if (
    !(await context.receive(event.id, event.type, {
      resource: 'id' in object ? object.id : undefined,
      orderId: meta?.byPageOrder,
      paymentId: meta?.byPagePayment,
    }))
  )
    return;
  await processStripeEvent(g, event);
});

async function processStripeEvent(g: Gateway, event: Stripe.Event) {
  check(event.livemode === g.live && !event.account, 'Unexpected Stripe event source');
  const notice = { delivery: event.id, at: new Date(event.created * 1000) };
  switch (event.type) {
    case 'checkout.session.expired': {
      await expireCheckout(g, event.data.object);
      break;
    }
    case 'checkout.session.completed':
    case 'checkout.session.async_payment_succeeded':
      await complete(g, event.data.object.id, notice);
      break;
    case 'invoice.paid':
      await invoicePaid(g, event.data.object.id, notice);
      break;
    case 'customer.subscription.updated':
    case 'customer.subscription.deleted': {
      const sub = event.data.object;
      if (!sub.metadata.byPageOrder) return;
      const paid = await g.api.invoices.list({ subscription: sub.id, status: 'paid', limit: 1 });
      if (paid.data.length) await invoicePaid(g, paid.data[0].id, notice);
      break;
    }
    case 'charge.refunded':
    case 'refund.updated':
    case 'refund.created': {
      const intent = id(event.data.object.payment_intent);
      if (intent) await reconcileIntent(g, intent, notice);
      break;
    }
  }
}

async function expireCheckout(g: Gateway, s: Stripe.Checkout.Session) {
  const row = await orderFor(g, s.metadata, id(s.customer));
  if (row && s.status === 'expired') {
    await bindSession(g, row, s);
    await transact(async (tx) => {
      await tx.$queryRaw`SELECT id FROM billing_order WHERE id=${row.id} FOR UPDATE`;
      await tx.$executeRaw`UPDATE billing_payment SET status='EXPIRED',expires=LEAST(expires,now()),updated=now()
            WHERE id=${row.payment_id} AND order_id=${row.id} AND wallet=${row.user_id}
              AND gateway='STRIPE' AND status='PENDING'`;
      await tx.$executeRaw`UPDATE billing_order SET status='EXPIRED',expires=LEAST(expires,now()),updated=now()
            WHERE id=${row.id} AND wallet=${row.user_id} AND platform='web' AND status='PENDING' AND NOT paid
              AND NOT EXISTS(SELECT 1 FROM billing_payment WHERE order_id=${row.id}
                AND status IN ('PENDING','REQUIRES_ACTION','SUCCEEDED'))`;
    });
  }
}

// Recover a completed checkout even if no webhook has arrived. Requests never
// accept session, customer or payment IDs supplied by the browser.
export async function syncStripe(userId: string) {
  const g = gateway();
  const [customer] = await database.$queryRaw<
    { customer: string }[]
  >`SELECT customer FROM billing_stripe_customers
    WHERE user_id=${userId} AND live=${g.live}`;
  if (!customer) return;
  requireEnvironment((await getConfig()).config, userId, g.live);
  const notice = { delivery: 'sync:' + Date.now(), at: new Date() };
  for await (const session of g.api.checkout.sessions.list({
    customer: customer.customer,
    status: 'complete',
    limit: 100,
  })) {
    if (session.metadata?.byPageOrder && session.mode === 'payment')
      await complete(g, session.id, notice, userId);
  }
  for await (const invoice of g.api.invoices.list({
    customer: customer.customer,
    status: 'paid',
    limit: 100,
  })) {
    if (invoice.parent?.subscription_details?.metadata?.byPageOrder)
      await invoicePaid(g, invoice.id, notice, userId);
  }
}

export async function reconcileStripeOrder(target: Target) {
  const g = gateway();
  const prefix = g.live ? 'live:' : 'sandbox:';
  if (
    (target.txn && !target.txn.startsWith(prefix)) ||
    (target.source && !target.source.startsWith(prefix))
  )
    return unavailable('Stripe 订单环境与当前密钥不同');
  requireEnvironment((await getConfig()).config, target.wallet, g.live);
  const [row] = await database.$queryRaw<Checkout[]>`SELECT * FROM billing_stripe_checkouts
    WHERE id=${target.id} AND payment_id=${target.payment_id} AND user_id=${target.wallet}`;
  const notice = { delivery: 'audit:' + Date.now(), at: new Date() };
  let subscription = target.source?.slice(prefix.length);
  let anchor: string | undefined;
  if (row) {
    if (row.live !== g.live) return unavailable('Stripe 订单环境与当前密钥不同');
    const session = await locateSession(g, row);
    if (!session) return pending('尚未找到 Stripe Checkout 会话');
    if (session.status === 'expired') {
      await expireCheckout(g, session);
      return verified('Stripe 已确认结账会话过期');
    }
    if (session.status !== 'complete' || session.payment_status !== 'paid')
      return pending('Stripe 尚未确认到账');
    const payment = await complete(g, session.id, notice, target.wallet);
    check(
      payment && (!target.txn || target.txn === prefix + payment),
      'Stripe checkout payment mismatch',
    );
    if (!subscription) subscription = id(session.subscription);
    check(
      (id(session.subscription) ?? null) === (subscription ?? null),
      'Stripe subscription mismatch',
    );
    anchor = id(session.invoice);
  } else if (subscription && target.txn) {
    // Every renewal has its own local order/payment, but only the original
    // payment has a Checkout Session. Resolve the exact invoice first.
    const intent = target.txn.slice(prefix.length);
    const links = await g.api.invoicePayments.list({
      payment: { type: 'payment_intent', payment_intent: intent },
      status: 'paid',
    });
    anchor = id(links.data[0]?.invoice);
    check(
      anchor && !links.has_more && links.data.length === 1,
      'Missing or ambiguous Stripe invoice payment',
    );
    const payment = await invoicePaid(g, anchor, notice, target.wallet);
    check(payment === intent, 'Stripe renewal payment mismatch');
  } else return unavailable('订单没有 Stripe 结账或续费记录');
  if (subscription) {
    check(anchor, 'Subscription without a paid invoice');
    const subsequent: string[] = [];
    let found = false;
    for await (const invoice of g.api.invoices.list({ subscription, status: 'paid', limit: 100 })) {
      if (invoice.id === anchor) {
        found = true;
        break;
      }
      subsequent.push(invoice.id);
    }
    check(found, 'Invoice does not belong to Stripe subscription');
    for (const invoice of subsequent.reverse())
      check(await invoicePaid(g, invoice, notice, target.wallet), 'Unbound Stripe renewal');
  }
  return verified('Stripe 实收金额、成功退款和后续续费已核实');
}

export async function scanStripe(from: Date, to: Date): Promise<Tally> {
  const g = gateway();
  const tally = { checked: 0, issues: 0 };
  const types = [
    'checkout.session.completed',
    'checkout.session.async_payment_succeeded',
    'checkout.session.expired',
    'invoice.paid',
    'customer.subscription.updated',
    'customer.subscription.deleted',
    'charge.refunded',
    'refund.created',
    'refund.updated',
  ];
  for await (const event of g.api.events.list({
    types,
    created: { gte: Math.floor(+from / 1000), lt: Math.ceil(+to / 1000) },
    limit: 100,
  })) {
    if (event.account) continue;
    await inspectChannel(tally, 'stripe', event.id, async () => {
      await processStripeEvent(g, event);
      await database.$executeRaw`UPDATE billing_webhook_log SET status='PROCESSED',processed_at=now(),updated_at=now()
        WHERE gateway='STRIPE' AND event_id=${event.id} AND status<>'PROCESSED'`;
    });
  }
  return tally;
}
