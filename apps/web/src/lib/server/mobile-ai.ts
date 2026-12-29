import 'server-only';
import { createHash } from 'node:crypto';
import { authEnabled } from './auth-config';
import { z } from 'zod';
import { guestHash, requestPlatform } from './billing/charging';
import { serverAIConfig } from './ai-config';
import { normalizeAIUrl } from '@/api-client/ai-endpoint';
import { modelReady } from './ai-provider';
import { effectiveTranslationPrompt } from '../translation-prompt';
import { MobileAuthError, mobileAuthOrigin, requireMobileSession } from './mobile-auth';

/** Public configuration identity for local history isolation; excludes keys and sessions. */
export function mobileAIContextKey(config: { baseUrl: string; model: string }) {
  return createHash('sha256')
    .update(JSON.stringify([normalizeAIUrl(config.baseUrl), config.model]))
    .digest('hex');
}

/** Freeze a translation run's provider, model and prompt without exposing their credentials. */
export function mobileTranslationContextKey(config: {
  baseUrl: string;
  model: string;
  translationPrompt?: string;
}) {
  return createHash('sha256')
    .update(
      JSON.stringify([
        normalizeAIUrl(config.baseUrl),
        config.model,
        effectiveTranslationPrompt(config.translationPrompt),
      ]),
    )
    .digest('hex');
}

export function mobileGuest(request: Request) {
  mobileAuthOrigin(request);
  const platform = requestPlatform(request);
  if (
    platform === 'web' ||
    request.headers.has('authorization') ||
    request.headers.has('x-reader-user') ||
    !z.uuid().safeParse(request.headers.get('x-fiction-guest')).success
  )
    throw new MobileAuthError('invalid_guest', 403);
  const userId = guestHash(request);
  return { userId, platform, guestHash: userId.slice('guest:'.length) };
}

// A supplied credential must be valid. Only requests without a credential may use the guest wallet.
export async function mobileAI(request: Request, optional = false) {
  const session = request.headers.has('authorization') ? await requireMobileSession(request) : null;
  const requiresIdentity = authEnabled();
  if (!session && optional && requiresIdentity && !request.headers.has('x-fiction-guest'))
    return { config: null, authenticated: false };
  const identity = session
    ? { userId: session.user.id, platform: session.platform }
    : requiresIdentity
      ? mobileGuest(request)
      : undefined;
  const config = await serverAIConfig(identity?.userId, identity?.platform);
  return {
    config: modelReady(config) ? config : null,
    authenticated: !!session,
    userId: identity?.userId,
  };
}
