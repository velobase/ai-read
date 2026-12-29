import { randomUUID } from 'expo-crypto';
import { fetch as nativeFetch } from 'expo/fetch';
import { Linking } from 'react-native';
import { nativeBilling, type StorePrice, type StoreReceipt } from '../../modules/bypage-billing';
import { notifyBalanceChange } from '@/api-client/billing-events';
import type { BillingSnapshot, Offer } from '@/api-client/billing';
import { BillingController, type BillingCommand, type Receipt } from '@/api-client/billing-client';
import { accountRevision, accountSnapshot, requestScope } from './account';
import {
  deviceHeaders,
  deviceInfo,
  forgetGuest,
  guestId,
  guestPurchases,
  platform,
  rememberGuestPurchase,
} from './billing-identity';
import { apiOrigin } from './server-origin';

function store() {
  if (!nativeBilling) throw new Error('unavailable');
  return nativeBilling;
}

const query = (o: Offer) => ({
  productId: o.mapping.productId,
  basePlan: o.mapping.basePlan,
  period: o.period,
});

function ownsReceipt(d: BillingSnapshot, receipt: StoreReceipt) {
  return (
    !!receipt.accountToken &&
    (receipt.accountToken === d.accountToken || d.accountTokens?.includes(receipt.accountToken))
  );
}

// Never race two checkout prompts or let a recovery pass consume a new purchase
// while its original verification (with its locked offer) is still in progress.
let serial = Promise.resolve();
function exclusive<T>(operation: () => Promise<T>): Promise<T> {
  const result = serial.then(operation);
  serial = result.then(
    () => undefined,
    () => undefined,
  );
  return result;
}

export function mobileBilling(revision: number, user?: string) {
  const current = () => {
    const a = accountSnapshot();
    return (
      accountRevision() === revision &&
      !a.loading &&
      !a.busy &&
      a.origin === apiOrigin &&
      a.session?.user.id === user
    );
  };
  let quotes = new Map<string, StorePrice>();
  let priceRevision = 0;
  async function send<T>(command: BillingCommand): Promise<T> {
    if (!current()) throw new Error('account_changed');
    const scope = requestScope(apiOrigin, undefined, 60000);
    try {
      const auth = await scope.headers();
      if (!!auth.Authorization !== !!user) throw new Error('account_changed');
      const linking = command.op === 'linkGuest';
      const guest = !user ? guestId() : linking ? guestPurchases(user)[0] : undefined;
      if (linking && (!guest || !user)) throw new Error('account_changed');
      const response = await nativeFetch(scope.origin + '/api/billing', {
        method: 'POST',
        credentials: 'omit',
        redirect: 'error',
        signal: scope.signal,
        headers: {
          Origin: scope.origin,
          'Content-Type': 'application/json',
          ...deviceHeaders(),
          ...auth,
          ...(guest ? { 'X-Fiction-Guest': guest } : {}),
          ...(command.key ? { 'Idempotency-Key': command.key } : {}),
        },
        body: JSON.stringify({ ...command, ...deviceInfo() }),
      });
      const value = await response.json();
      scope.assertCurrent();
      if (linking && user && guest && value.code === 'guest_linked') forgetGuest(user, guest);
      else await scope.checkStatus(response.status);
      if (!response.ok)
        throw new Error(value.code || value.error || 'unavailable', { cause: value });
      if (linking && user && guest) forgetGuest(user, guest);
      return value as T;
    } finally {
      scope.close();
    }
  }

  const verified = new Set<string>();
  async function verify(d: BillingSnapshot, receipt: StoreReceipt, command?: BillingCommand) {
    if (!current() || !ownsReceipt(d, receipt)) throw new Error('account_changed');
    const { productId, transactionId, purchaseToken, signedTransaction } = receipt;
    const updated = await send<BillingSnapshot>({
      ...command,
      op: 'verify',
      receipt: { productId, transactionId, purchaseToken, signedTransaction },
    });
    if (!current() || updated.userId !== d.userId) throw new Error('account_changed');
    if (!user) rememberGuestPurchase(guestId());
    // The Play server acknowledges or consumes only after the wallet transaction commits.
    if (platform === 'ios' && transactionId)
      await store().finish(transactionId, receipt.accountToken);
    verified.add(transactionId || purchaseToken!);
    return updated;
  }

  async function reconcile(manual: boolean) {
    if (!nativeBilling || !current()) return false;
    const receipts = (await nativeBilling.receipts(manual)).filter(
      (r) => manual || !verified.has(r.transactionId || r.purchaseToken!),
    );
    if (!receipts.length || !current()) return false;
    // A newly created payment id will not appear on the pre-purchase snapshot.
    const d = await send<BillingSnapshot>({ op: 'snapshot' });
    if (!d.accountToken) return false;
    let updated = false;
    let failed: unknown;
    for (const receipt of receipts) {
      if (!current()) break;
      if (!ownsReceipt(d, receipt)) continue;
      try {
        await verify(d, receipt);
        updated = true;
      } catch (error) {
        console.error('[billing] transaction recovery', error);
        failed = error;
      }
    }
    if (manual && failed) throw failed;
    return updated;
  }
  const controller = new BillingController({
    current,
    send,
    key: randomUUID,
    prices: async (d) => {
      if (!d.accountToken || d.platform !== platform) throw new Error('unavailable');
      const request = ++priceRevision;
      const products = await store().products(d.offers.map(query));
      if (!current() || request !== priceRevision) throw new Error('quote_changed');
      quotes = new Map(products.map((p) => [p.productId, p]));
      return Object.fromEntries(
        d.offers.flatMap((o) => {
          const price = quotes.get(o.mapping.productId)?.price;
          return price ? [[o.sku, price]] : [];
        }),
      );
    },
    manage: async (data) => {
      if (data.member?.platform !== platform) throw new Error('subscription_conflict');
      if (platform === 'android')
        await Linking.openURL('https://play.google.com/store/account/subscriptions');
      else await Linking.openURL('https://apps.apple.com/account/subscriptions');
    },
    restore: async () => {
      await exclusive(() => reconcile(true));
    },
    checkout: (d, offer, command) =>
      exclusive(async () => {
        const quote = quotes.get(offer.mapping.productId);
        if (!quote || !d.accountToken || !current()) throw new Error('quote_changed');
        const old =
          offer.kind === 'subscription' && d.member?.platform === platform ? d.member : null;
        const order = await send<Receipt>(command);
        if (!order.orderId || !/^[a-f0-9]{8}(-[a-f0-9]{4}){3}-[a-f0-9]{12}$/.test(order.paymentId))
          throw new Error('invalid_checkout');
        if (!current()) throw new Error('account_changed');
        const cancelGuest = !user ? rememberGuestPurchase(guestId()) : undefined;
        const result = await store()
          .purchase({
            ...query(offer),
            paymentId: order.paymentId,
            priceKey: quote.priceKey,
            oldProduct: old?.productId || '',
            mode: old ? (old.rank > offer.rank ? 'deferred' : 'upgrade') : '',
            linkedAccounts: [d.accountToken, ...(d.accountTokens || [])].join(','),
          })
          .catch(async (error: unknown) => {
            // Failures identified before presenting the native checkout are safe to release.
            const message = error instanceof Error ? error.message : String(error);
            const reason = ['quote_changed', 'subscription_conflict'].find((code) =>
              message.includes(code),
            );
            if (reason) {
              cancelGuest?.();
              await send({ op: 'abandonPayment', key: command.key });
              throw new Error(reason, { cause: error });
            }
            throw error;
          });
        if (result.state === 'cancel') cancelGuest?.();
        if (result.state === 'pending') return order;
        if (result.state !== 'paid') return result.state;
        try {
          if (
            result.receipt.accountToken !== order.paymentId ||
            result.receipt.productId !== offer.mapping.productId
          )
            throw new Error('invalid_receipt');
          return await verify({ ...d, accountToken: order.paymentId }, result.receipt, {
            ...command,
            orderId: order.orderId,
          });
        } catch (error) {
          // Keep the original transaction unfinished for automatic recovery.
          console.error('[billing] verify', error);
          return order;
        }
      }),
  });
  let recovering = false;
  async function recover() {
    if (!current() || recovering || !nativeBilling) return;
    recovering = true;
    try {
      const changed = await exclusive(() => reconcile(false));
      if (current() && changed) {
        notifyBalanceChange();
        if (controller.get().visible) void controller.refresh();
        else void controller.peek();
      }
    } catch (error) {
      console.error('[billing] recovery', error);
    } finally {
      recovering = false;
    }
  }
  return Object.assign(controller, { recover });
}
