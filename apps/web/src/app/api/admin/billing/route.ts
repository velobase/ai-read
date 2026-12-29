import { observedRoute } from '@/logger';
import { handler } from '@/lib/server/billing/http';
export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';
export const POST = observedRoute('api.admin.billing', handler(true), '/api/admin/billing');
export const GET = POST;
