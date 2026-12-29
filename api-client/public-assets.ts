// Public cover URLs arrive fully resolved. Never attach an API origin or credentials.
export const PUBLIC_ASSET_ORIGIN = 'https://cdn.leafread.ai';

const coverPaths = {
  fiction: /^\/fiction\/[a-f0-9]{64}\/[a-zA-Z0-9_-]+\.jpg$/,
  catalog: /^\/catalog\/[a-zA-Z0-9_-]+\/[a-f0-9]{64}\.(?:jpg|png|webp)$/,
};

export function isPublicCover(value: unknown, kind: keyof typeof coverPaths): value is string {
  return (
    typeof value === 'string' &&
    value.startsWith(PUBLIC_ASSET_ORIGIN) &&
    coverPaths[kind].test(value.slice(PUBLIC_ASSET_ORIGIN.length))
  );
}

// Imported books and offline copies retain their local, embedded cover.
export function isBookCover(value: unknown): value is string {
  return (
    (typeof value === 'string' && /^data:image\/(?:png|jpeg|webp);base64,/.test(value)) ||
    isPublicCover(value, 'catalog')
  );
}
