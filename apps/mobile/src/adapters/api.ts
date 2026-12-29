import { reportBillingFailure } from '@/api-client/billing-events';
import { randomUUID } from 'expo-crypto';
import { aiIdentityHeaders, billingCountryHeaders, isGuestLimit } from './billing-identity';
import { serviceFetch } from './service-fetch';
import { CompletionStream, createApiClient, type ReadingQuestion } from '@/api-client';
import { measured } from './diagnostics';

export { apiOrigin, normalizeServerOrigin } from './server-origin';
import { apiOrigin } from './server-origin';
import { requestScope } from './account';

export const checkConnection = (origin = apiOrigin, signal?: AbortSignal) =>
  measured('server.check', () =>
    createApiClient(async (path) => {
      const scope = requestScope(origin, signal, 8000);
      try {
        const headers = await scope.headers();
        const response = await serviceFetch(`${scope.origin}${path}`, {
          signal: scope.signal,
          headers: { Accept: 'application/json', ...aiIdentityHeaders(headers) },
        });
        await scope.checkStatus(response.status);
        const body: unknown = await response.json();
        scope.assertCurrent();
        return { status: response.status, body };
      } finally {
        scope.close();
      }
    }).getCapabilities(),
  );

export function askReading(
  origin: string,
  question: ReadingQuestion,
  signal: AbortSignal,
  onText: (text: string) => void,
) {
  return readingCompletion(origin, question, 'ask', signal, onText);
}
async function readingCompletion(
  origin: string,
  input: ReadingQuestion,
  action: 'ask',
  signal: AbortSignal,
  onText: (text: string) => void,
) {
  return measured('ai.ask', async () => {
    const scope = requestScope(origin, signal);
    let result: string;
    try {
      const headers = await scope.headers();
      const response = await serviceFetch(`${scope.origin}/api/mobile/v1/${action}`, {
        method: 'POST',
        signal: scope.signal,
        headers: {
          'Content-Type': 'application/json',
          Accept: 'text/event-stream',
          ...billingCountryHeaders(),
          'Idempotency-Key': randomUUID(),
          Origin: scope.origin,
          ...aiIdentityHeaders(headers),
        },
        body: JSON.stringify(input),
      });
      await scope.checkStatus(response.status);
      if (!response.ok) {
        const raw = await response.text();
        let body: unknown = raw;
        try {
          body = JSON.parse(raw);
        } catch {
          // Keep a non-JSON upstream response intact in the error cause.
        }
        scope.assertCurrent();
        if (!isGuestLimit(body)) reportBillingFailure(response.status, body);
        const message =
          body && typeof body === 'object' && 'error' in body && typeof body.error === 'string'
            ? body.error
            : `HTTP ${response.status}`;
        throw Object.assign(new Error(message, { cause: body }), {
          code: isGuestLimit(body) ? 'guest_limit' : undefined,
          status: response.status,
          requestId: response.headers.get('x-request-id'),
        });
      }
      const reader = response.body?.getReader();
      if (!reader) throw new Error('empty_response');
      const decoder = new TextDecoder();
      const stream = new CompletionStream();
      let bytes = 0,
        last = '';
      try {
        while (!stream.done) {
          scope.assertCurrent();
          const { done, value } = await reader.read();
          scope.assertCurrent();
          if (value) bytes += value.byteLength;
          if (bytes > 2 * 1024 * 1024) throw new Error('response_too_large');
          const text = stream.push(decoder.decode(value, { stream: !done }));
          if (text !== last) {
            last = text;
            onText(text);
          }
          if (done) break;
        }
        result = stream.finish();
      } finally {
        await reader.cancel().catch(() => {});
        reader.releaseLock();
      }
      // Cleanup itself awaits native IO, so validate again before committing a result.
      scope.assertCurrent();
      return result;
    } finally {
      scope.close();
    }
  });
}
