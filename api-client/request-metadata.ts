// Only for first-party API calls. Cloudflare adds location headers at the edge.
export type ClientMetadata = {
  platform: 'ios' | 'android' | 'web';
  version?: string;
  build?: string;
  updateId?: string;
  osVersion?: string;
  deviceModel?: string;
  locale?: string;
  channel?: string;
  environment?: string;
  deviceId?: string;
  installationId?: string;
  sessionId?: string;
  requestId?: string;
};

const uuid = /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i;
const token = /^[a-z0-9][a-z0-9_.+-]{0,63}$/i;

// Keeping the allowlist on both sides also prevents invalid native header values
// (for example a non-ASCII model name) from breaking a reader request.
export const clientFields = {
  platform: ['X-Bypage-Client', 'app.platform', /^(ios|android|web)$/],
  version: ['X-Bypage-Version', 'app.version', token],
  build: ['X-Bypage-Build', 'app.build', token],
  updateId: ['X-Bypage-Update-Id', 'app.update.id', uuid],
  osVersion: ['X-Bypage-OS-Version', 'os.version', token],
  deviceModel: ['X-Bypage-Device-Model', 'device.model.name', /^[\w][\w .,+()-]{0,79}$/],
  locale: ['X-Bypage-Locale', 'app.locale', /^[a-z]{2,8}(?:-[a-z0-9]{1,8}){0,6}$/i],
  channel: ['X-Bypage-Channel', 'app.channel', token],
  environment: ['X-Bypage-Environment', 'app.environment', token],
  deviceId: [
    'X-Bypage-Device-Id',
    'leafread.device.id',
    /^(?:[0-9a-f]{1,16}|[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12})$/i,
  ],
  installationId: [
    'X-Bypage-Installation-Id',
    'app.installation.id',
    /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i,
  ],
  sessionId: ['X-Bypage-Session-Id', 'session.id', uuid],
  // Ingress may replace X-Request-Id. Keep this UUID separate from the server trace ID.
  requestId: ['X-Bypage-Request-Id', 'app.request.id', uuid],
} as const satisfies Record<keyof ClientMetadata, readonly [string, string, RegExp]>;

export function requestHeaders(metadata: ClientMetadata): Record<string, string> {
  const headers: Record<string, string> = {};
  for (const key of Object.keys(clientFields) as (keyof ClientMetadata)[]) {
    const [header, , pattern] = clientFields[key];
    const value = metadata[key];
    if (value && pattern.test(value)) headers[header] = value;
  }
  return headers;
}
