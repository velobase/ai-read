import { z } from 'zod';
import { currentRequestId, logException, observedRoute } from '@/logger';
import { accountBody } from '@/lib/server/account-request';
import { administrator } from '@/lib/server/admin';
import { campaignKey, attPromptTriggers } from '@/lib/appsflyer-events';
import { saveAppsFlyerSettings } from '@/lib/server/appsflyer-settings';

export const runtime = 'nodejs';

const input = z.strictObject({
  platform: z.enum(['ios', 'android']),
  enabled: z.boolean(),
  events: z.array(z.string()),
  activationTurns: z.int32().positive(),
  attPromptTrigger: z.enum(attPromptTriggers),
  debugInstallations: z.array(z.uuidv4().toLowerCase()),
  deepLinkMap: z.record(z.string().regex(campaignKey), z.string().regex(campaignKey)),
  version: z.int32().positive(),
  devKey: z
    .string()
    .trim()
    .regex(/^[!-~]+$/)
    .max(128)
    .nullish(),
  s2sKey: z
    .string()
    .trim()
    .regex(/^[!-~]+$/)
    .max(4096)
    .nullish(),
});

async function handlePOST(request: Request) {
  const requestId = currentRequestId();
  try {
    const admin = await administrator();
    if (!admin) return Response.json({ error: 'forbidden' }, { status: 403 });
    const body = await accountBody(request, 256 * 1024).catch((error) => {
      logException('admin.appsflyer.input', error, { requestId });
      return null;
    });
    const parsed = input.safeParse(body);
    if (!parsed.success) return Response.json({ error: 'invalid', requestId }, { status: 400 });
    const result = await saveAppsFlyerSettings(admin.id, parsed.data);
    if ('error' in result)
      return Response.json(
        { ...result, requestId },
        { status: result.error === 'conflict' ? 409 : 400 },
      );
    return Response.json(result, { headers: { 'Cache-Control': 'no-store' } });
  } catch (error) {
    logException('admin.appsflyer.save', error, { requestId });
    return Response.json({ error: 'failed', requestId }, { status: 500 });
  }
}

export const POST = observedRoute('api.admin.appsflyer', handlePOST, '/api/admin/appsflyer');
