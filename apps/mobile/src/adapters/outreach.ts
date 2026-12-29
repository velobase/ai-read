import { fetch as nativeFetch } from 'expo/fetch';
import type { OutreachRequest, OutreachSnapshot } from '@/api-client/outreach';
import type { Locale } from '../i18n';
import { accountSnapshot, requestScope } from './account';
import { apiOrigin } from './server-origin';
import { deviceHeaders, platform } from './billing-identity';
import { installationId } from './push-device';

export type Action = Omit<OutreachRequest, 'platform' | 'installationId' | 'locale' | 'timezone'>;

export async function outreach(
  action: Action,
  user: string,
  revision: number,
  locale: Locale,
  signal: AbortSignal,
): Promise<OutreachSnapshot> {
  const account = accountSnapshot();
  if (
    account.revision !== revision ||
    !account.verified ||
    account.session?.user.id !== user ||
    account.busy
  )
    throw new Error('account_changed');
  const scope = requestScope(apiOrigin, signal, 35000);
  try {
    const auth = await scope.headers();
    if (!auth.Authorization) throw new Error('account_changed');
    const body: OutreachRequest = {
      ...action,
      platform,
      locale,
      timezone: Intl.DateTimeFormat().resolvedOptions().timeZone,
      installationId: await installationId(),
    };
    scope.assertCurrent();
    const response = await nativeFetch(scope.origin + '/api/outreach', {
      method: 'POST',
      headers: {
        ...deviceHeaders(),
        ...auth,
        Origin: scope.origin,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify(body),
      signal: scope.signal,
      credentials: 'omit',
      redirect: 'error',
    });
    const text = await response.text();
    await scope.checkStatus(response.status);
    if (!response.ok) throw new Error('push.' + action.op + ' ' + response.status + ' ' + text);
    const result = JSON.parse(text) as OutreachSnapshot;
    if (result.userId !== user) throw new Error('account_changed');
    return result;
  } finally {
    scope.close();
  }
}
