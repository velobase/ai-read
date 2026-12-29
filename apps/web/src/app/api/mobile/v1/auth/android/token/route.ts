import { exchangeAndroid } from '@/lib/server/android-auth';
import { mobileAuthFailure, mobileAuthBody } from '@/lib/server/mobile-auth';
import { observedRoute } from '@/logger';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export const POST = observedRoute('api.account', async (request: Request) => {
  try {
    return Response.json(await exchangeAndroid(request, await mobileAuthBody(request)), {
      headers: { 'Cache-Control': 'no-store' },
    });
  } catch (error) {
    return mobileAuthFailure(error);
  }
});
