import { mobileCapabilities } from '@/api-client';
import { observedRoute } from '@/logger';
import { mobileAI, mobileAIContextKey, mobileTranslationContextKey } from '@/lib/server/mobile-ai';
import { nativeAuthConfigured } from '@/lib/server/auth-config';
import { mobileAuthFailure } from '@/lib/server/mobile-auth';

export const dynamic = 'force-dynamic';
async function handleGET(request: Request) {
  try {
    const { config, authenticated } = await mobileAI(request, true);
    return Response.json(
      {
        ...mobileCapabilities,
        nativeAccount: nativeAuthConfigured(),
        authenticated,
        nativeAI: !!config,
        nativeTranslation: !!config,
        ...(config
          ? {
              aiModel: config.model,
              aiContextKey: mobileAIContextKey(config),
              translationContextKey: mobileTranslationContextKey(config),
            }
          : {}),
      },
      { headers: { 'Cache-Control': 'no-store' } },
    );
  } catch (error) {
    return mobileAuthFailure(error);
  }
}

export const GET = observedRoute('api.config', handleGET, '/api/mobile/v1/config');
