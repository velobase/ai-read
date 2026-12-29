import { useSyncExternalStore } from 'react';
import { rotateRequestSession, serviceFetch, serviceHeaders } from './service-fetch';
import * as nativeAuth from '../../modules/bypage-auth';
import { measured } from './diagnostics';
import { detachGuest } from './billing-identity';
import { markLogin, releaseNotifications } from './push-device';
import { apiOrigin, requireServiceOrigin } from './server-origin';
import { type MobilePermission } from '@/api-client';

export type AccountSession = {
  user: { id: string; name: string | null; email: string; image?: string | null };
  expiresAt: string;
  sessionId: string;
  permissions: MobilePermission[];
};
type AccountState = {
  origin: string;
  session: AccountSession | null;
  loading: boolean;
  busy: boolean;
  verified: boolean;
  revision: number;
  issue: '' | 'expired' | 'offline' | 'storage' | 'origin';
};
let state: AccountState = {
  origin: '',
  session: null,
  loading: false,
  busy: false,
  verified: false,
  revision: 0,
  issue: '',
};
const listeners = new Set<() => void>();
const requests = new Set<AbortController>();
function publish(patch: Partial<AccountState>) {
  // Restoring a cached identity at launch and renewing the same account keep this session.
  if (
    !state.loading &&
    patch.session !== undefined &&
    patch.session?.user.id !== state.session?.user.id
  )
    rotateRequestSession();
  state = { ...state, ...patch };
  for (const listener of listeners) listener();
}
function invalidate(patch: Partial<AccountState> = {}) {
  for (const controller of requests) controller.abort();
  requests.clear();
  publish({ ...patch, revision: state.revision + 1 });
}
const cancelled = () => Object.assign(new Error('cancelled'), { name: 'AbortError' });
export const accountAvailable = () => nativeAuth.available;
export const libraryAccountAvailable = () => nativeAuth.libraryAvailable;
export const accountSnapshot = () => state;
export const accountRevision = () => state.revision;
export function subscribeAccount(listener: () => void) {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}
export const useAccount = () =>
  useSyncExternalStore(subscribeAccount, accountSnapshot, accountSnapshot);

/** Identity changes are synchronous; pending work cannot acquire a new account halfway through. */
export function initializeAccount() {
  const origin = apiOrigin;
  if (origin === state.origin) return;
  void nativeAuth.cancelSignIn();
  invalidate({
    origin,
    session: null,
    loading: !!origin && nativeAuth.available,
    busy: false,
    verified: false,
    issue: '',
  });
  const revision = state.revision;
  if (!origin || !nativeAuth.available) return;
  void import('./account-cleanup').then((cleanup) => cleanup.retryAccountCleanup()).catch(() => {});
  void nativeAuth
    .readSession(origin)
    .then((session) => {
      if (state.revision !== revision) return;
      if (session) {
        detachGuest(session.user.id);
        invalidate({ session, loading: false });
      } else publish({ loading: false });
      if (session) void refreshAccount();
    })
    .catch(() => {
      if (state.revision === revision) publish({ loading: false, issue: 'storage' });
    });
}

export function requestScope(raw: string, signal?: AbortSignal, timeout?: number) {
  const origin = requireServiceOrigin(raw);
  if (!origin) throw new Error('not_configured');
  const revision = state.revision;
  const session = origin === state.origin && !state.busy ? state.session : null;
  const controller = new AbortController();
  const abort = () => controller.abort();
  if (signal?.aborted) abort();
  else signal?.addEventListener('abort', abort, { once: true });
  requests.add(controller);
  const timer = timeout ? setTimeout(abort, timeout) : undefined;
  const assertCurrent = () => {
    if (controller.signal.aborted || state.revision !== revision) throw cancelled();
  };
  return {
    origin,
    signal: controller.signal,
    assertCurrent,
    async headers(): Promise<Record<string, string>> {
      assertCurrent();
      // A credential exists only for this request's captured session and exact origin.
      const authorization = session
        ? await nativeAuth.authorization(origin, session.sessionId)
        : null;
      assertCurrent();
      if (session && !authorization) {
        await expireAccount(revision, origin, session.sessionId);
        throw new Error('native_session_expired');
      }
      return authorization ? { Authorization: authorization } : {};
    },
    async checkStatus(status: number) {
      assertCurrent();
      if (status === 401 && session) {
        await expireAccount(revision, origin, session.sessionId);
        throw new Error('native_session_expired');
      }
    },
    close() {
      if (timer) clearTimeout(timer);
      requests.delete(controller);
      signal?.removeEventListener('abort', abort);
    },
  };
}
async function expireAccount(revision: number, origin: string, sessionId: string) {
  if (state.revision !== revision || state.origin !== origin) return;
  invalidate({ session: null, verified: false, issue: 'expired', loading: false, busy: true });
  releaseNotifications();
  const clearingRevision = state.revision;
  // No remote logout is needed for an already invalid server session.
  await nativeAuth.clearSession(origin, sessionId).catch(() => {});
  if (state.revision === clearingRevision) publish({ busy: false });
}
type SignInMethod =
  | { method: 'apple' | 'google' }
  | { method: 'email'; challengeId: string; code: string }
  | { method: 'library'; expectedSessionId: string };

export const signInAccount = (provider: 'apple' | 'google' = 'google') =>
  signIn({ method: provider });
export const signInEmailAccount = (challengeId: string, code: string) =>
  signIn({ method: 'email', challengeId, code });
/** A separate confirmation fences the account shown to the user before granting sync. */
export const signInLibraryAccount = (expectedSessionId: string) =>
  signIn({ method: 'library', expectedSessionId });
async function signIn(input: SignInMethod) {
  const origin = state.origin;
  if (!origin || !nativeAuth.available || state.busy || state.loading)
    throw new Error('native_auth_unavailable');
  if (input.method === 'email' && state.session) throw new Error('account_changed');
  if (input.method === 'library') {
    if (!nativeAuth.libraryAvailable) throw new Error('native_library_auth_unavailable');
    if (!input.expectedSessionId || state.session?.sessionId !== input.expectedSessionId)
      throw new Error('account_changed');
  }
  invalidate({ busy: true, issue: '' });
  const revision = state.revision;
  try {
    const session = await measured('account.signin', async () => {
      const metadata = await serviceHeaders();
      if (revision !== state.revision || state.origin !== origin) throw cancelled();
      if (input.method === 'library')
        return nativeAuth.signInLibrary(origin, input.expectedSessionId, metadata);
      if (input.method === 'email')
        return nativeAuth.signInEmail(origin, input.challengeId, input.code, metadata);
      return nativeAuth.signIn(origin, input.method, metadata);
    });
    if (revision !== state.revision || state.origin !== origin) throw cancelled();
    if (state.session && state.session.user.id !== session.user.id) releaseNotifications();
    if (input.method !== 'library') markLogin(session.user.id);
    detachGuest(session.user.id);
    invalidate({ session, busy: false, verified: true, issue: '' });
  } finally {
    if (revision === state.revision) publish({ busy: false });
  }
}
export async function signOutAccount() {
  const origin = state.origin;
  if (state.busy) return undefined;
  const metadata = serviceHeaders();
  void nativeAuth.cancelSignIn();
  invalidate({ session: null, busy: true, verified: false, issue: '' });
  releaseNotifications();
  const revision = state.revision;
  try {
    const result = await measured('account.signout', async () =>
      nativeAuth.logout(origin, await metadata),
    );
    return state.revision === revision ? result.revoked : undefined;
  } finally {
    if (state.revision === revision) publish({ busy: false });
  }
}
let refreshingRevision: number | undefined;
export async function refreshAccount() {
  if (refreshingRevision === state.revision || !state.session || state.busy || state.loading)
    return;
  const revision = state.revision;
  refreshingRevision = revision;
  const scope = requestScope(state.origin, undefined, 35000);
  try {
    const current = state.session!;
    const metadata = await serviceHeaders();
    scope.assertCurrent();
    const session = await nativeAuth.renewSession(state.origin, current.sessionId, metadata);
    scope.assertCurrent();
    if (
      session.sessionId !== current.sessionId ||
      session.user.id !== current.user.id ||
      session.permissions.length !== current.permissions.length ||
      session.permissions.some((permission) => !current.permissions.includes(permission))
    )
      throw new Error('invalid_account_response');
    publish({ session, verified: true, issue: '' });
  } catch (cause) {
    if (cause instanceof Error && /native_session_expired/.test(cause.message)) {
      const session = state.session;
      if (session) await expireAccount(revision, scope.origin, session.sessionId);
    }
    try {
      scope.assertCurrent();
      publish({ verified: false, issue: 'offline' });
    } catch {
      /* New identity owns the UI. */
    }
  } finally {
    scope.close();
    if (refreshingRevision === revision) refreshingRevision = undefined;
  }
}

/** Called only after explicit destructive confirmation and switching away from account storage. */
export async function deleteAccount(expectedUserId: string) {
  const { origin, session } = state;
  if (!session || session.user.id !== expectedUserId || state.busy || state.loading)
    throw new Error('account_changed');
  const authorization = await nativeAuth.authorization(origin, session.sessionId);
  if (!authorization || state.session !== session || state.busy) throw new Error('account_changed');
  invalidate({ busy: true, issue: '' });
  const revision = state.revision;
  try {
    const response = await serviceFetch(`${origin}/api/mobile/v1/account`, {
      method: 'DELETE',
      signal: AbortSignal.timeout(35000),
      headers: { 'Content-Type': 'application/json', Origin: origin, Authorization: authorization },
      body: JSON.stringify({ confirmation: expectedUserId }),
    });
    if (!response.ok) throw new Error('account_deletion_retry');
    releaseNotifications();
    let cleanupPending = false;
    try {
      const cleanup = await import('./account-cleanup');
      await cleanup.queueAccountCleanup(origin, expectedUserId);
    } catch {
      cleanupPending = true;
    }
    try {
      await nativeAuth.clearSession(origin, session.sessionId);
    } catch {
      cleanupPending = true;
    }
    if (state.revision === revision)
      invalidate({ session: null, busy: false, verified: false, issue: '' });
    return { cleanupPending };
  } finally {
    if (state.revision === revision) publish({ busy: false });
  }
}
