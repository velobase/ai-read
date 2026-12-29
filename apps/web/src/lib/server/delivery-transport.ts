import 'server-only';

export class ProviderError extends Error {
  constructor(
    readonly code: string,
    readonly retryable: boolean,
    readonly disableEndpoint = false,
    cause?: unknown,
    readonly retryAfterMs = 0,
  ) {
    super(code, { cause });
    this.name = 'ProviderError';
  }
}

export type ExpoResult = { status: 'ok' | 'error'; id?: string; details?: { error?: string } };
type GatewayResponse = {
  data?: ExpoResult | ExpoResult[] | Record<string, ExpoResult>;
  errors?: { code?: string }[];
  error?: { details?: { errorCode?: string }[] };
  id?: string;
  name?: string;
};

export async function post(
  url: string,
  headers: Record<string, string>,
  body: BodyInit,
  web = false,
) {
  const response = await fetch(url, {
    method: 'POST',
    headers,
    body,
    redirect: 'manual',
    cache: 'no-store',
    signal: AbortSignal.timeout(15_000),
  });
  const raw = await response.text();
  const metadata = {
    status: response.status,
    headers: Object.fromEntries(response.headers),
    body: raw,
  };
  if (web && response.ok) return {} as GatewayResponse;
  let json: GatewayResponse = {};
  let parseError: unknown;
  try {
    json = JSON.parse(raw);
    if (!json || typeof json !== 'object') throw new TypeError('Expected a JSON object');
  } catch (error) {
    parseError = error;
  }
  if (!response.ok || parseError) {
    const code =
      json?.error?.details?.find?.((detail) => detail.errorCode)?.errorCode ||
      json?.errors?.[0]?.code ||
      (response.ok ? 'invalid_response' : `http_${response.status}`);
    const retry = response.headers.get('retry-after');
    const after = retry
      ? Number.isFinite(+retry)
        ? +retry * 1000
        : Date.parse(retry) - Date.now()
      : 0;
    throw new ProviderError(
      code,
      response.ok || [408, 409, 425, 429].includes(response.status) || response.status >= 500,
      code === 'UNREGISTERED' || (web && [404, 410].includes(response.status)),
      { ...metadata, parseError },
      Number.isFinite(after) ? after : 0,
    );
  }
  return json;
}

export async function sendResend(
  idempotencyKey: string,
  message: {
    from: string;
    to: string[];
    subject: string;
    html: string;
    text: string;
    tags?: { name: string; value: string }[];
    headers?: Record<string, string>;
  },
) {
  const key = process.env.RESEND_API_KEY;
  if (!key) throw new ProviderError('resend_not_configured', false);
  const response = await post(
    'https://api.resend.com/emails',
    {
      Authorization: `Bearer ${key}`,
      'Content-Type': 'application/json',
      'Idempotency-Key': idempotencyKey,
    },
    JSON.stringify(message),
  );
  if (!response.id) throw new ProviderError('invalid_resend_response', true, false, response);
  return response.id;
}
