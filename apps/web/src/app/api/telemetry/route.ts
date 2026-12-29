import { logException } from '@/logger';
import { accountBody } from '@/lib/server/account-request';
import { analyticsBatch, analyticsConfig, exportAnalytics } from '@/lib/server/analytics';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

const headers = { 'Cache-Control': 'no-store' };

function allowedConfig(request: Request) {
  if (request.headers.get('dnt') === '1' || request.headers.get('sec-gpc') === '1') return null;
  return analyticsConfig();
}

export function GET(request: Request) {
  const config = allowedConfig(request);
  return Response.json(config ? { enabled: true, ...config } : { enabled: false }, { headers });
}

export async function POST(request: Request) {
  const config = allowedConfig(request);
  if (!config) return new Response(null, { status: 204, headers });
  try {
    const body = await accountBody(request, 24 * 1024);
    const batch = analyticsBatch(body);
    if (!batch) return new Response(null, { status: 400, headers });
    return new Response(null, { status: await exportAnalytics(config, batch), headers });
  } catch (error) {
    logException('analytics.request', error);
    return new Response(null, { status: 400, headers });
  }
}
