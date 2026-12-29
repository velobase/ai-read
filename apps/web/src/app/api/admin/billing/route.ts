import { handler } from '@/lib/server/billing/http';
export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';
export const POST = handler(true);
export const GET = POST;
