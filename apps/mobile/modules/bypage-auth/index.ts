import { requireOptionalNativeModule } from 'expo-modules-core';
import { readMobilePermissions, type MobilePermission } from '@/api-client';
import { validSyncId } from '@/reading';

export type AuthSession = {
  origin: string;
  sessionId: string;
  expiresAt: string;
  permissions: MobilePermission[];
  user: {
    id: string;
    name: string;
    email: string;
    image: string | null;
    bio?: string;
    color?: string;
    createdAt?: string;
  };
};

type NativeSession = AuthSession;
type RequestIdentity = { deviceId?: string; installationId?: string; deviceModel?: string };
type RequestHeaders = Record<string, string>;
type NativeAuth = {
  requestIdentity(): Promise<RequestIdentity>;
  signInWithProvider(
    origin: string,
    provider: 'google' | 'apple',
    metadata: RequestHeaders,
  ): Promise<NativeSession>;
  signInEmail(
    origin: string,
    challengeId: string,
    code: string,
    metadata: RequestHeaders,
  ): Promise<NativeSession>;
  signInLibrary(
    origin: string,
    expectedSessionId: string,
    metadata: RequestHeaders,
  ): Promise<NativeSession>;
  renewSession(
    origin: string,
    expectedSessionId: string,
    metadata: RequestHeaders,
  ): Promise<NativeSession>;
  readSession(origin: string): Promise<NativeSession | null>;
  authorization(origin: string, expectedSessionId: string): Promise<string | null>;
  cancelSignIn(): Promise<void>;
  clearSession(origin: string, expectedSessionId: string | null): Promise<void>;
  logout(origin: string, metadata: RequestHeaders): Promise<{ revoked: boolean }>;
};

const native = requireOptionalNativeModule<NativeAuth>('ByPageAuth');
export const available = !!native;
export const libraryAvailable = available;

// Share the native read across concurrent requests. Retry after first unlock or a temporary
// storage failure. Missing diagnostics must never prevent login or reading.
let identity: Promise<RequestIdentity> | undefined;
export function requestIdentity(): Promise<RequestIdentity> {
  if (!native) return Promise.resolve({});
  identity ??= native
    .requestIdentity()
    .then((value) => {
      if (!value.installationId || !value.deviceId) identity = undefined;
      return value;
    })
    .catch((error) => {
      identity = undefined;
      console.error('request.identity', error);
      return {};
    });
  return identity;
}

function module(): NativeAuth {
  if (!available) throw new Error('native_auth_unavailable');
  return native!;
}

function publicSession(value: NativeSession, origin: string): AuthSession {
  const permissions = readMobilePermissions(value.permissions);
  if (
    value.origin !== origin ||
    !validSyncId(value.user?.id) ||
    !validSyncId(value.sessionId) ||
    !permissions?.includes('account_ai') ||
    !Number.isFinite(Date.parse(value.expiresAt))
  )
    throw new Error('invalid_auth_response');
  return { ...value, permissions };
}
export const signIn = async (
  origin: string,
  provider: 'google' | 'apple',
  metadata: RequestHeaders,
) => {
  return publicSession(await module().signInWithProvider(origin, provider, metadata), origin);
};
export async function signInEmail(
  origin: string,
  challengeId: string,
  code: string,
  metadata: RequestHeaders,
): Promise<AuthSession> {
  return publicSession(await module().signInEmail(origin, challengeId, code, metadata), origin);
}
export async function signInLibrary(
  origin: string,
  expectedSessionId: string,
  metadata: RequestHeaders,
): Promise<AuthSession> {
  if (!libraryAvailable) throw new Error('native_library_auth_unavailable');
  const session = publicSession(
    await module().signInLibrary(origin, expectedSessionId, metadata),
    origin,
  );
  if (!session.permissions.includes('library_sync')) throw new Error('invalid_auth_permissions');
  return session;
}
/** Cached public identity only; a server 401 must clear it, while an outage must not. */
export const readSession = async (origin: string): Promise<AuthSession | null> => {
  const session = await module().readSession(origin);
  return session ? publicSession(session, origin) : null;
};
/** Use only as a transient, same-origin request header; never persist, log or put in UI state. */
export const authorization = (origin: string, expectedSessionId: string) =>
  module().authorization(origin, expectedSessionId);
export const cancelSignIn = () => (available ? native!.cancelSignIn() : Promise.resolve());
/** An expected session fences a late 401 from clearing a newer successful sign-in. */
export const clearSession = (origin: string, expectedSessionId?: string) =>
  available ? native!.clearSession(origin, expectedSessionId ?? null) : Promise.resolve();
export const logout = (origin: string, metadata: RequestHeaders) =>
  module().logout(origin, metadata);

export async function renewSession(
  origin: string,
  expectedSessionId: string,
  metadata: RequestHeaders,
): Promise<AuthSession> {
  return publicSession(await module().renewSession(origin, expectedSessionId, metadata), origin);
}
