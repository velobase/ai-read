import { observedRoute } from '@/logger';
import { googleWebhook } from '@/lib/server/billing/payments-google';
export const runtime = 'nodejs';
export const POST = observedRoute(
  'api.billing.webhook',
  googleWebhook,
  '/api/billing/webhooks/google',
);
