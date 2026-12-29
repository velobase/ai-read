import { apiFetch } from '@/lib/api-fetch';
import { BillingController, type BillingCommand, type Receipt } from '@/api-client/billing-client';
import { storageKey, storageUserId } from './storage-scope';

function country() {
  const region = new Intl.Locale(navigator.language).region;
  return region && /^[A-Z]{2}$/.test(region) ? region : undefined;
}

const checkoutKey = () => storageKey('billing-checkout');
type Checkout = { receipt: Receipt };
export function checkoutReturn() {
  const status = new URLSearchParams(window.location.search).get('checkout');
  if (status !== 'success' && status !== 'cancel') return;
  const raw = sessionStorage.getItem(checkoutKey());
  let checkout: Checkout | undefined;
  if (raw) {
    sessionStorage.removeItem(checkoutKey());
    try {
      checkout = JSON.parse(raw);
    } catch (error) {
      console.error('[billing] checkout state', error);
    }
  }
  return { status, checkout } as const;
}

export function webBilling(user?: string, modal = false) {
  const current = () => !!user && user === storageUserId();
  async function send<T>(command: BillingCommand): Promise<T> {
    if (!current()) throw new Error('account_changed');
    const region = country();
    const response = await apiFetch('/api/billing', {
      method: 'POST',
      credentials: 'same-origin',
      redirect: 'error',
      cache: 'no-store',
      headers: {
        'Content-Type': 'application/json',
        'X-Reader-User': user!,
        'X-Bypage-Client': 'web',
        ...(region ? { 'X-Bypage-Country': region } : {}),
        ...(command.key ? { 'Idempotency-Key': command.key } : {}),
      },
      body: JSON.stringify({ ...command, platform: 'web', country: region }),
    });
    const data = await response.json();
    if (!current()) throw new Error('account_changed');
    if (!response.ok) throw new Error(data.code || data.error || 'unavailable', { cause: data });
    return data as T;
  }

  async function redirect(command: BillingCommand) {
    // When invoked over a reader, keep its unsent prompt and pending story turn intact.
    const tab = modal ? window.open('about:blank', '_blank') : null;
    try {
      if (modal && !tab) throw new Error('popup_blocked');
      if (tab) tab.opener = null;
      const { url, orderId, paymentId } = await send<{ url: string } & Receipt>(command);
      const receipt = command.op === 'checkout' ? { orderId, paymentId } : undefined;
      if (receipt && (!orderId || !paymentId)) throw new Error('invalid_checkout');
      const destination = new URL(url);
      const host = receipt ? 'checkout.stripe.com' : 'billing.stripe.com';
      if (
        destination.protocol !== 'https:' ||
        destination.host !== host ||
        destination.username ||
        destination.password
      )
        throw new Error('invalid_checkout');
      if (tab?.closed) {
        return 'cancel' as const;
      }
      const target = tab || window;
      if (receipt) target.sessionStorage.setItem(checkoutKey(), JSON.stringify({ receipt }));
      if (tab) tab.location.replace(destination.href);
      else window.location.assign(destination.href);
      return receipt || ('cancel' as const);
    } catch (error) {
      tab?.close();
      throw error;
    }
  }
  const controller = new BillingController({
    key: () => crypto.randomUUID(),
    current,
    send,
    checkout: (_d, _offer, command) => redirect(command),
    manage: async (_d, command) => {
      await redirect(command);
    },
  });
  return controller;
}

export function price(amountMinor: number, currency: string, locale: string) {
  const formatter = new Intl.NumberFormat(locale, { style: 'currency', currency });
  const decimals = formatter.resolvedOptions().maximumFractionDigits ?? 2;
  return formatter.format(amountMinor / 10 ** decimals);
}
