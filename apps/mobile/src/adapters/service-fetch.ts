import { requestHeaders } from '@/api-client/request-metadata';
import Constants from 'expo-constants';
import { randomUUID } from 'expo-crypto';
import { getLocales } from 'expo-localization';
import { channel, updateId } from 'expo-updates';
import { fetch, type FetchRequestInit } from 'expo/fetch';
import { Platform } from 'react-native';
import { version } from '../../package.json';
import { requestIdentity } from '../../modules/bypage-auth';
import { nativeBuild, platform } from './billing-identity';
import { apiOrigin } from './server-origin';

// Independent of the authentication token, guest key, and notification registration.
let sessionId = randomUUID();
const environment = Constants.expoConfig?.extra?.environment;

export function rotateRequestSession() {
  sessionId = randomUUID();
}

// Native sign-in can issue multiple HTTP requests. Each transport supplies its own
// request UUID while retaining the session captured when the operation started.
export async function serviceHeaders(requestId?: string) {
  const session = sessionId;
  const identity = await requestIdentity();
  return requestHeaders({
    deviceId: identity.deviceId,
    installationId: identity.installationId,
    platform,
    version: Constants.expoConfig?.version ?? version,
    build: nativeBuild?.toString(),
    updateId: updateId ?? undefined,
    channel: channel ?? undefined,
    environment:
      environment === 'production' || environment === 'development' ? environment : undefined,
    osVersion: Platform.OS === 'android' ? Platform.constants.Release : String(Platform.Version),
    deviceModel: Platform.OS === 'android' ? Platform.constants.Model : identity.deviceModel,
    locale: getLocales()[0]?.languageTag,
    sessionId: session,
    requestId,
  });
}

export async function serviceFetch(input: string, init: FetchRequestInit) {
  const url = new URL(input);
  if (url.origin !== apiOrigin || url.username || url.password || !url.pathname.startsWith('/api/'))
    throw new Error('unsupported_service_url');

  const headers = new Headers(init.headers);
  const metadata = await serviceHeaders(randomUUID());
  for (const [key, value] of Object.entries(metadata)) headers.set(key, value);
  return fetch(url.href, { ...init, headers, credentials: 'omit', redirect: 'error' });
}
