import { stripeWebhook as receive } from '@/lib/server/billing/payments-stripe';

export const runtime = 'nodejs';
export const POST = receive;
