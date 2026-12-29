import { z } from 'zod';
import { logException, observedRoute, currentRequestId } from '@/logger';
import { administrator } from '@/lib/server/admin';
import { transact } from '@/lib/server/billing/ledger';
import { adminOrders } from '@/lib/server/billing/order-history';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

async function handleGET(request: Request) {
  const requestId = currentRequestId();
  const reply = (body: unknown, status = 200) =>
    Response.json(body, {
      status,
      headers: {
        'Cache-Control': 'private, no-store',
        'X-Request-Id': requestId,
      },
    });
  let actor: string | undefined;
  try {
    actor = (await administrator())?.id;
    if (!actor) return reply({ error: '需要管理员权限' }, 403);
    if (request.headers.has('x-reader-user') && request.headers.get('x-reader-user') !== actor)
      return reply({ error: '登录账号已切换' }, 401);
    const input = Object.fromEntries(new URL(request.url).searchParams);
    const result = await transact(async (tx) => {
      await tx.$executeRaw`SET TRANSACTION ISOLATION LEVEL REPEATABLE READ, READ ONLY`;
      return adminOrders(tx, input);
    });
    return reply(result);
  } catch (error) {
    logException('billing.orders.admin', error, { actor, requestId });
    if (error instanceof z.ZodError) return reply({ error: '请检查查询条件' }, 400);
    return reply({ error: '订单暂时无法读取' }, 503);
  }
}

export const GET = observedRoute('api.admin.orders', handleGET, '/api/admin/orders');
