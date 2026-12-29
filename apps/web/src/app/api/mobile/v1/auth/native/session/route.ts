import { mobileAuthFailure, revokeMobileSession } from '@/lib/server/mobile-auth';
import { observedRoute } from '@/logger';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';
async function handleDELETE(request: Request) {
  try {
    await revokeMobileSession(request);
    return Response.json({ ok: true }, { headers: { 'Cache-Control': 'no-store' } });
  } catch (error) {
    return mobileAuthFailure(error);
  }
}

export const DELETE = observedRoute(
  'api.account.sessions',
  handleDELETE,
  '/api/mobile/v1/auth/native/session',
);
