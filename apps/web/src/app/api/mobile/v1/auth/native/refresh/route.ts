import { renewNativeSession } from '@/lib/server/native-provider-auth';
import { mobileAuthFailure } from '@/lib/server/mobile-auth';
import { observedRoute } from '@/logger';
export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';
async function handlePOST(request: Request) {
  try {
    return Response.json(await renewNativeSession(request), {
      headers: { 'Cache-Control': 'no-store' },
    });
  } catch (error) {
    return mobileAuthFailure(error);
  }
}

export const POST = observedRoute('api.account', handlePOST, '/api/mobile/v1/auth/native/refresh');
