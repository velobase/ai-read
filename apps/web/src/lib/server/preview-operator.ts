import { timingSafeEqual } from 'node:crypto';

// Only the local, guest-mode development server may use HTTP Basic for EAS preview.
// This identity is never an application administrator.
export function previewLoginEnabled(headers: Headers) {
  const host = headers.get('host');
  return (
    process.env.NODE_ENV === 'development' &&
    process.env.AUTH_ENABLED === 'false' &&
    !process.env.AUTH_GOOGLE_ID &&
    !process.env.AUTH_GOOGLE_SECRET &&
    process.env.EXPO_UPDATE_CHANNELS === 'preview' &&
    (process.env.LEAF_PREVIEW_ADMIN_PASSWORD?.length ?? 0) >= 32 &&
    !!host &&
    /^127\.0\.0\.1:\d+$/.test(host) &&
    process.env.APP_ORIGIN === 'http://' + host
  );
}

export function previewOperator(headers: Headers) {
  if (!previewLoginEnabled(headers)) return null;
  const id = 'local-preview';
  const expected = Buffer.from(
    'Basic ' + Buffer.from(id + ':' + process.env.LEAF_PREVIEW_ADMIN_PASSWORD).toString('base64'),
  );
  const input = Buffer.from(headers.get('authorization') ?? '');
  return input.length === expected.length && timingSafeEqual(expected, input) ? { id } : null;
}
