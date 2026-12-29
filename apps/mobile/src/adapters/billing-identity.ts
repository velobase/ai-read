import { Platform } from 'react-native';
import Constants from 'expo-constants';
import { randomUUID } from 'expo-crypto';
import { getLocales } from 'expo-localization';
import Storage from 'expo-sqlite/kv-store';
import { apiOrigin } from './server-origin';

export const platform = Platform.OS === 'android' ? 'android' : 'ios';
export const nativeBuild =
  platform === 'android'
    ? (Constants.platform?.android?.versionCode ?? Constants.expoConfig?.android?.versionCode)
    : (Constants.platform?.ios?.buildNumber ?? Constants.expoConfig?.ios?.buildNumber);
const build = Number(nativeBuild) || 0;

export function deviceInfo() {
  const region = getLocales()[0]?.regionCode?.toUpperCase() || '';
  return { platform, build, country: /^[A-Z]{2}$/.test(region) ? region : undefined };
}

// Only endpoints that need the existing billing region receive this header.
export function billingCountryHeaders(): Record<string, string> {
  const { country } = deviceInfo();
  return country ? { 'X-Bypage-Country': country } : {};
}

const guestKey = 'fiction-guest:' + apiOrigin;
const pending = (guest: string) => 'billing-guest:' + apiOrigin + ':' + guest;
const owned = (user: string) => 'billing-link:' + apiOrigin + ':' + user;

export function guestId() {
  const saved = Storage.getItemSync(guestKey);
  if (saved) return saved;
  const id = randomUUID();
  Storage.setItemSync(guestKey, id);
  return id;
}

export function aiIdentityHeaders(auth: Record<string, string>): Record<string, string> {
  return auth.Authorization ? auth : { ...auth, 'X-Fiction-Guest': guestId() };
}

export function isGuestLimit(error: unknown) {
  const detail = error as { code?: string; cause?: { code?: string } } | null;
  return detail?.code === 'guest_limit' || detail?.cause?.code === 'guest_limit';
}

export function rememberGuestPurchase(guest: string) {
  const prior = Storage.getItemSync(pending(guest));
  Storage.setItemSync(pending(guest), '1');
  return () => {
    if (!prior) Storage.removeItemSync(pending(guest));
  };
}

// Keep unclaimed purchases scoped to the first signed-in account on this device.
// Signing in without a purchase leaves the previously accessible guest library intact.
export function detachGuest(user: string) {
  const guest = Storage.getItemSync(guestKey);
  if (!guest) return;
  if (Storage.getItemSync(pending(guest))) {
    const ids = guestPurchases(user);
    if (!ids.includes(guest)) Storage.setItemSync(owned(user), JSON.stringify([...ids, guest]));
    Storage.removeItemSync(guestKey);
    Storage.removeItemSync(pending(guest));
  }
}

export function guestPurchases(user: string): string[] {
  return JSON.parse(Storage.getItemSync(owned(user)) || '[]');
}

export function forgetGuest(user: string, guest: string) {
  Storage.setItemSync(
    owned(user),
    JSON.stringify(guestPurchases(user).filter((id) => id !== guest)),
  );
}
