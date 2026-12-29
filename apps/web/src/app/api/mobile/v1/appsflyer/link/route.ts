import { clientFields } from '@/api-client/request-metadata';
import { resolveAppsFlyerStory } from '@/lib/server/appsflyer-settings';
import { observedRoute } from '@/logger';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

async function handleGET(request: Request) {
  const platform = request.headers.get(clientFields.platform[0]);
  const production = request.headers.get(clientFields.environment[0]) === 'production';
  const campaign = new URL(request.url).searchParams.get('campaign');
  const story =
    production && campaign && (platform === 'ios' || platform === 'android')
      ? await resolveAppsFlyerStory(platform, campaign)
      : null;
  return Response.json({ story }, { headers: { 'Cache-Control': 'private, no-store' } });
}

export const GET = observedRoute('api.config', handleGET, '/api/mobile/v1/appsflyer/link');
