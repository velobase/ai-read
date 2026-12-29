import { accountBody } from '@/lib/server/account-request';
import { administrator } from '@/lib/server/admin';
import { previewOperator } from '@/lib/server/preview-operator';
import { logException, observedRoute, currentRequestId } from '@/logger';
import {
  canPublish,
  changeUpdate,
  command,
  filters,
  listUpdates,
  UpdatesConflict,
  writableChannels,
} from '@/lib/server/updates';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

async function handle(request: Request) {
  const requestId = currentRequestId();
  const respond = (body: unknown, status = 200) =>
    Response.json(body, {
      status,
      headers: { 'X-Request-Id': requestId, 'Cache-Control': 'private, no-store' },
    });
  let actor: string | undefined;
  let operation: unknown;
  try {
    actor = (previewOperator(request.headers) ?? (await administrator()))?.id;
    if (!actor) return respond({ error: 'forbidden' }, 403);
    if (request.method === 'GET') {
      const query = filters.safeParse(Object.fromEntries(new URL(request.url).searchParams));
      if (!query.success) return respond({ error: 'invalid' }, 400);
      operation = query.data;
      return respond(await listUpdates(query.data, actor));
    }
    if (!process.env.EXPO_TOKEN?.trim()) return respond({ error: 'unconfigured' }, 503);
    if (!canPublish(actor)) return respond({ error: 'readonly' }, 403);
    let payload;
    try {
      payload = command.parse(await accountBody(request));
    } catch (error) {
      logException('updates.input', error, { requestId, actor });
      return respond({ error: 'invalid' }, 400);
    }
    operation = payload;
    if (!writableChannels().includes(payload.channel)) return respond({ error: 'readonly' }, 403);
    const result = await changeUpdate(payload);
    console.info(
      JSON.stringify({
        timestamp: new Date().toISOString(),
        event: 'updates.admin',
        requestId,
        actor,
        operation,
        result,
      }),
    );
    return respond(result);
  } catch (error) {
    logException('updates.admin', error, { requestId, actor, operation });
    if (error instanceof UpdatesConflict) return respond({ error: 'conflict' }, 409);
    return respond({ error: request.method === 'GET' ? 'unavailable' : 'unconfirmed' }, 502);
  }
}

export const GET = observedRoute('api.admin.updates', handle, '/api/admin/updates');
export const POST = GET;
