import { appName, translate } from '../i18n';
import { createFictionClient, saveRequests, type FictionClient } from '@/api-client';
import { serviceFetch } from './service-fetch';
import { randomUUID } from 'expo-crypto';
import { aiIdentityHeaders, billingCountryHeaders, isGuestLimit } from './billing-identity';
import { accountRevision, requestScope } from './account';
import { apiOrigin } from './server-origin';

const createSave = saveRequests(randomUUID, () => String(accountRevision()));

// Scope the entire operation, including the response stream, to one account.
export async function withFictionClient<T>(
  signal: AbortSignal,
  run: (client: FictionClient) => Promise<T>,
): Promise<T> {
  const scope = requestScope(apiOrigin, signal);
  try {
    const client = createFictionClient(async (path, init) => {
      const auth = await scope.headers();
      const headers = new Headers(init.headers);
      for (const [key, value] of Object.entries(billingCountryHeaders())) headers.set(key, value);
      if (init.method === 'POST' && !headers.has('Idempotency-Key'))
        headers.set('Idempotency-Key', randomUUID());
      headers.set('Origin', scope.origin);
      for (const [key, value] of Object.entries(aiIdentityHeaders(auth))) headers.set(key, value);
      scope.assertCurrent();
      const response = await serviceFetch(scope.origin + path, {
        method: init.method,
        headers,
        body: init.body as string | undefined,
        signal: scope.signal,
      });
      await scope.checkStatus(response.status);
      return response as unknown as Response;
    }, createSave);
    const result = await run(client);
    scope.assertCurrent();
    return result;
  } finally {
    scope.close();
  }
}

export function fictionError(error: unknown, zh: boolean): string {
  if (isGuestLimit(error)) return translate(zh ? 'zh-CN' : 'en', 'guestAiLimit');
  if (error instanceof Error && 'code' in error && error.message) return error.message;
  return zh
    ? `没能连接到${appName('zh-CN')}，请稍后重试。`
    : `Could not reach ${appName('en')}. Please try again.`;
}
