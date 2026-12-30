import { z } from 'zod';
import { currentRequestId, logException, observedRoute } from '@/logger';
import { administrator } from '@/lib/server/admin';
import { accountBody } from '@/lib/server/account-request';
import { saveEmailSettings } from '@/lib/server/email-settings';

export const runtime = 'nodejs';

const input = z.strictObject({
  loginEnabled: z.boolean(),
  androidLoginEnabled: z.boolean(),
  bindingEnabled: z.boolean(),
  version: z.int().positive(),
});

async function handlePOST(request: Request) {
  const requestId = currentRequestId();
  try {
    const admin = await administrator();
    if (!admin) return Response.json({ error: 'forbidden' }, { status: 403 });
    const body = await accountBody(request).catch((error) => {
      logException('admin.authentication.input', error, { requestId });
      return null;
    });
    const parsed = input.safeParse(body);
    if (!parsed.success) return Response.json({ error: 'invalid', requestId }, { status: 400 });
    const saved = await saveEmailSettings(admin.id, parsed.data);
    if (!saved) return Response.json({ error: 'conflict', requestId }, { status: 409 });
    return Response.json(saved, { headers: { 'Cache-Control': 'no-store' } });
  } catch (error) {
    logException('admin.authentication.save', error, { requestId });
    return Response.json({ error: 'failed', requestId }, { status: 500 });
  }
}

export const POST = observedRoute(
  'api.admin.authentication',
  handlePOST,
  '/api/admin/authentication',
);
