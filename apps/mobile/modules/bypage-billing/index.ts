import { requireOptionalNativeModule, type EventSubscription } from 'expo-modules-core';

export type ProductRequest = { productId: string; basePlan: string; period: string };
export type StorePrice = { productId: string; price: string; priceKey: string };
export type StoreReceipt = {
  productId: string;
  accountToken: string;
  transactionId?: string;
  signedTransaction?: string;
  purchaseToken?: string;
};
type PurchaseResult =
  { state: 'cancel' | 'pending' | 'scheduled' } | { state: 'paid'; receipt: StoreReceipt };

type NativeBilling = {
  products(queries: ProductRequest[]): Promise<StorePrice[]>;
  purchase(
    request: ProductRequest & {
      paymentId: string;
      priceKey: string;
      oldProduct: string;
      mode: string;
      linkedAccounts: string;
    },
  ): Promise<PurchaseResult>;
  receipts(restore: boolean): Promise<StoreReceipt[]>;
  finish(transactionId: string, accountToken: string): Promise<void>;
  addListener(event: 'onStoreUpdate', listener: () => void): EventSubscription;
};

export const nativeBilling = requireOptionalNativeModule<NativeBilling>('ByPageBilling');
