import { createFictionClient, saveRequests, type FictionClient } from '@/api-client';
import { fetch as nativeFetch } from 'expo/fetch';
import { randomUUID } from 'expo-crypto';
import Storage from 'expo-sqlite/kv-store';
import { accountRevision, requestScope } from './account';
import { apiOrigin } from './server-origin';

const createSave = saveRequests(randomUUID, () => String(accountRevision()));

function guestId() {
  const key = 'fiction-guest:' + apiOrigin;
  const saved = Storage.getItemSync(key);
  if (saved) return saved;
  const id = randomUUID();
  Storage.setItemSync(key, id);
  return id;
}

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
      headers.set('Origin', scope.origin);
      if (auth.Authorization) headers.set('Authorization', auth.Authorization);
      else headers.set('X-Fiction-Guest', guestId());
      scope.assertCurrent();
      const response = await nativeFetch(scope.origin + path, {
        method: init.method,
        headers,
        body: init.body as string | undefined,
        signal: scope.signal,
        credentials: 'omit',
        redirect: 'error',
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
  if (error instanceof Error && 'code' in error && error.message) return error.message;
  return zh ? '没能连接到叶子阅读，请稍后重试。' : 'Could not reach LeafRead. Please try again.';
}
