import { clientFields } from '@/api-client/request-metadata';
import { currentRequestId, logException, observedRoute } from '@/logger';
import { appsFlyerConfig } from '@/lib/server/appsflyer-settings';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

const headers = { 'Cache-Control': 'private, no-store' };

async function handleGET(request: Request) {
  const platform = request.headers.get(clientFields.platform[0]);
  const environment = request.headers.get(clientFields.environment[0]);
  // Client hints only select a public SDK configuration. They are not credentials.
  if (environment !== 'production' || (platform !== 'ios' && platform !== 'android'))
    return Response.json({ enabled: false }, { headers });
  try {
    const installation = request.headers.get(clientFields.installationId[0]);
    const config = await appsFlyerConfig(platform, installation);
    return Response.json(config, { headers });
  } catch (error) {
    logException('appsflyer.config', error, { requestId: currentRequestId(), platform });
    return Response.json({ enabled: false }, { status: 503, headers });
  }
}

export const GET = observedRoute('api.config', handleGET, '/api/mobile/v1/appsflyer');
