import { z } from 'zod';
import { logException, observedRoute, currentRequestId } from '@/logger';
import { credentialText } from '@/lib/billing-constraints';
import { administrator } from '@/lib/server/admin';
import { accountBody } from '@/lib/server/account-request';
import { BillingError } from '@/lib/server/billing/config';
import { enqueueOrder, reconciliationStatus } from '@/lib/server/billing/reconciliation-api';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

const orderId = z
  .string()
  .trim()
  .min(1)
  .max(512)
  .regex(/^[^\u0000]+$/);
const query = z.strictObject({ orderId: orderId.optional() });
const confirm = z.strictObject({
  orderId,
  confirmed: z.literal(true),
  reason: z
    .string()
    .trim()
    .min(1)
    .max(1500)
    .refine((reason) => !credentialText.test(reason) && !/[\u0000\ud800-\udfff]/u.test(reason)),
});

async function handler(request: Request) {
  const requestId = currentRequestId();
  const reply = (body: unknown, status = 200) =>
    Response.json(body, {
      status,
      headers: {
        'Cache-Control': 'private, no-store',
        'X-Request-Id': requestId,
      },
    });
  const submitting = request.method === 'POST';
  let actor: string | undefined;
  let order: string | undefined;
  try {
    const origin = request.headers.get('origin');
    if (
      (submitting || origin !== null) &&
      origin !== new URL(process.env.APP_ORIGIN || request.url).origin
    )
      return reply({ error: 'origin' }, 403);
    actor = (await administrator())?.id;
    if (!actor) return reply({ error: 'forbidden' }, 403);
    if (request.headers.get('x-reader-user') !== actor)
      return reply({ error: 'account_changed' }, 401);
    if (!submitting) {
      const parsed = query.parse(Object.fromEntries(new URL(request.url).searchParams));
      order = parsed.orderId;
      return reply(await reconciliationStatus(order));
    }
    let body: unknown;
    try {
      body = await accountBody(request, 16384);
    } catch (error) {
      logException('billing.orders.reconciliation.body', error, { actor, requestId });
      return reply({ error: 'invalid' }, 400);
    }
    const input = confirm.parse(body);
    order = input.orderId;
    const job = await enqueueOrder(order, actor, input.reason);
    return reply({ id: job.id, state: job.state }, 202);
  } catch (error) {
    logException('billing.orders.reconciliation', error, {
      requestId,
      actor,
      order,
      method: request.method,
    });
    if (error instanceof z.ZodError) return reply({ error: 'invalid' }, 400);
    if (error instanceof BillingError) return reply({ error: error.code }, error.status);
    return reply({ error: 'unavailable' }, 503);
  }
}

export const GET = observedRoute('api.admin.orders', handler, '/api/admin/orders/reconciliation');
export const POST = GET;
