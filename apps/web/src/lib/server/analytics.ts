import 'server-only';
import { safeClientEvent, type ClientEvent } from '@/api-client/telemetry';
import { beginOperation } from '@/logger';

export function analyticsConfig() {
  const token = process.env.POSTHOG_PROJECT_TOKEN?.trim();
  if (
    process.env.NODE_ENV !== 'production' ||
    process.env.APP_ORIGIN !== 'https://leafread.ai' ||
    !token ||
    !/^phc_[A-Za-z0-9_-]+$/.test(token)
  )
    return null;
  return { host: 'https://leaf.leafread.ai', token };
}

export function analyticsBatch(input: Record<string, unknown>) {
  // Anonymous per-page UUID; no account ID or stable cross-page identity is accepted.
  if (
    typeof input.sessionId !== 'string' ||
    !/^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/i.test(
      input.sessionId,
    ) ||
    !Array.isArray(input.events) ||
    !input.events.length ||
    input.events.length > 20
  )
    return null;
  const events = input.events
    .map((event) => safeClientEvent(event))
    .filter((event): event is ClientEvent => !!event);
  if (!events.length) return null;
  return { sessionId: input.sessionId, events };
}

// Bound cost and memory per process without storing IPs, user IDs or cookies.
let windowStart = 0;
let batches = 0;
let active = 0;
export async function exportAnalytics(
  config: NonNullable<ReturnType<typeof analyticsConfig>>,
  batch: NonNullable<ReturnType<typeof analyticsBatch>>,
) {
  if (Date.now() - windowStart > 60000) {
    windowStart = Date.now();
    batches = 0;
  }
  if (batches >= 120 || active >= 4) return 429;
  batches++;
  active++;
  const measurement = beginOperation('analytics.export');
  try {
    const response = await fetch(`${config.host}/batch/`, {
      method: 'POST',
      redirect: 'error',
      cache: 'no-store',
      signal: AbortSignal.timeout(4000),
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        api_key: config.token,
        batch: batch.events.map((event) => ({
          event: `bypage_${event.name}`,
          distinct_id: batch.sessionId,
          timestamp: new Date(event.at).toISOString(),
          properties: { ...event.properties, $process_person_profile: false, $geoip_disable: true },
        })),
      }),
    });
    if (!response.ok) {
      const error = new Error('PostHog batch request failed', {
        cause: {
          status: response.status,
          headers: Object.fromEntries(response.headers),
          body: await response.text(),
        },
      });
      measurement.finish('error', response.status, error);
      return 502;
    }
    await response.body?.cancel();
    measurement.finish('ok', response.status);
    return 204;
  } catch (error) {
    measurement.finish('error', 502, error);
    return 502;
  } finally {
    active--;
  }
}
