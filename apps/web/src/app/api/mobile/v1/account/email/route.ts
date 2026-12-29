import { observedRoute } from '@/logger';
import { mobileEmailStatus } from '@/lib/server/email-http';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';
export const GET = observedRoute('api.account', mobileEmailStatus, '/api/mobile/v1/account/email');
