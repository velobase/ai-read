import { observedRoute } from '@/logger';
import { appleWebhook } from '@/lib/server/billing/payments-apple';
export const runtime = 'nodejs';
export const POST = observedRoute(
  'api.billing.webhook',
  appleWebhook,
  '/api/billing/webhooks/apple',
);
