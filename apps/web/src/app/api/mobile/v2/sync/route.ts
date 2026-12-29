import { mobileSyncGET, mobileSyncPOST } from '@/lib/server/mobile-sync';
import { observedRoute } from '@/logger';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';
export const GET = observedRoute('api.sync.read', mobileSyncGET, '/api/mobile/v2/sync');
export const POST = observedRoute('api.sync.write', mobileSyncPOST, '/api/mobile/v2/sync');
