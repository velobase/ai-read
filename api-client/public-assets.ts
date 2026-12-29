// Public cover URLs arrive fully resolved. Never attach an API origin or credentials.
export const PUBLIC_ASSET_ORIGIN = 'https://cdn.leafread.ai';

const catalogCover = /^\/catalog\/[a-zA-Z0-9_-]+\/[a-f0-9]{64}\.(?:jpg|png|webp)$/;

// Imported books and offline copies retain their local, embedded cover.
export function isBookCover(value: unknown): value is string {
  return (
    (typeof value === 'string' && /^data:image\/(?:png|jpeg|webp);base64,/.test(value)) ||
    (typeof value === 'string' &&
      value.startsWith(PUBLIC_ASSET_ORIGIN) &&
      catalogCover.test(value.slice(PUBLIC_ASSET_ORIGIN.length)))
  );
}
