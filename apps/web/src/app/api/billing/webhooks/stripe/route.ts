import { observedRoute } from '@/logger';
import { stripeWebhook as receive } from '@/lib/server/billing/payments-stripe';

export const runtime = 'nodejs';
export const POST = observedRoute('api.billing.webhook', receive, '/api/billing/webhooks/stripe');
