import type { Platform, Copy } from './billing';
export type PaymentSummary = {
  id: string;
  gateway: string;
  status: string;
  amount: number;
  currency: string;
  transactionId: string | null;
  subscriptionId: string | null;
  createdAt: string;
  expiresAt: string;
};
export type OrderSummary = {
  id: string;
  sku: string;
  name: Copy;
  platform: Platform;
  type: string;
  status: string;
  quantity: number;
  amount: number;
  currency: string;
  createdAt: string;
  expiresAt: string;
  payments: PaymentSummary[];
  transactions: {
    id: string;
    kind: string;
    amount: number;
    currency: string;
    externalId: string;
    occurredAt: string;
  }[];
  delivery: {
    credits: number;
    bonus: number;
    reversed: number;
    startsAt: string | null;
    endsAt: string | null;
    completedAt: string;
  } | null;
};
export type OrderPage = { items: OrderSummary[]; nextCursor?: string };
