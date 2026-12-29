import { createHash } from 'node:crypto';
import { readdir, readFile } from 'node:fs/promises';
import { basename, extname, join, relative } from 'node:path';
import { putPublicAsset } from '../apps/web/src/lib/server/public-assets';
import covers from '../fiction/covers.json';
import { database } from '../prisma/database';
import { logException } from '../logger';
import { syncCatalogCovers } from './sync-catalog-covers';

const immutable = 'public, max-age=31536000, immutable';
const mutable = 'public, max-age=300, must-revalidate';
const types = new Map(
  Object.entries({
    '.js': 'application/javascript; charset=utf-8',
    '.mjs': 'application/javascript; charset=utf-8',
    '.css': 'text/css; charset=utf-8',
    '.json': 'application/json',
    '.woff2': 'font/woff2',
    '.woff': 'font/woff',
    '.ttf': 'font/ttf',
    '.otf': 'font/otf',
    '.bcmap': 'application/octet-stream',
    '.pfb': 'application/octet-stream',
    '.wasm': 'application/wasm',
    '.svg': 'image/svg+xml',
    '.jpg': 'image/jpeg',
    '.jpeg': 'image/jpeg',
    '.png': 'image/png',
    '.webp': 'image/webp',
    '.avif': 'image/avif',
    '.gif': 'image/gif',
    '.ico': 'image/x-icon',
    '.mp4': 'video/mp4',
    '.webm': 'video/webm',
    '.mp3': 'audio/mpeg',
    '.ogg': 'audio/ogg',
    '.m4a': 'audio/mp4',
  }),
);

type Asset = { path: string; key: string; mime: string; cache: string };

async function collect() {
  const files: Asset[] = [];
  function add(path: string, key: string, cache = immutable) {
    const mime =
      types.get(extname(key)) ??
      (basename(key).startsWith('LICENSE') ? 'text/plain; charset=utf-8' : undefined);
    if (!mime) throw new Error(`Unrecognized static asset: ${path}`);
    files.push({ path, key, mime, cache });
  }
  async function tree(dir: string, prefix: string) {
    const entries = await readdir(dir, { recursive: true, withFileTypes: true });
    for (const entry of entries) {
      if (!entry.isFile() || entry.name.endsWith('.map') || entry.name.startsWith('.')) continue;
      const path = join(entry.parentPath, entry.name);
      add(path, `${prefix}/${relative(dir, path)}`);
    }
  }

  // Only these public build outputs belong in R2. Never walk the standalone server
  // or publish support pages, database exports, source maps or reader uploads.
  await tree('release-assets/next', '_next/static');
  const pdf = 'release-assets/public/pdfjs';
  const { version } = JSON.parse(await readFile(join(pdf, 'version.json'), 'utf8'));
  if (!/^\d+\.\d+\.\d+$/.test(version)) throw new Error('Invalid PDF.js version');
  await tree(pdf, `pdfjs/${version}`);
  for (const [source, key] of Object.entries(covers)) {
    const path = join('release-assets/public', source);
    const digest = createHash('sha256')
      .update(await readFile(path))
      .digest('hex');
    if (key !== `fiction/${digest}/${basename(source)}`)
      throw new Error(`Fiction cover did not match build manifest: ${source}`);
    add(path, key);
  }
  add('release-assets/public/favicon.svg', 'favicon.svg', mutable);
  for (const name of await readdir('release-assets/public/logos')) {
    if (/^[a-z0-9-]+\.svg$/.test(name))
      add(`release-assets/public/logos/${name}`, `logos/${name}`, mutable);
  }
  return files;
}

async function publish() {
  if (!process.argv.includes('--covers-only')) {
    const files = await collect();
    for (let i = 0; i < files.length; i += 12) {
      await Promise.all(
        files.slice(i, i + 12).map(async ({ path, key, mime, cache }) => {
          try {
            await putPublicAsset(key, await readFile(path), mime, cache);
          } catch (cause) {
            throw new Error(`Failed to publish ${key}`, { cause });
          }
        }),
      );
    }
    console.info(JSON.stringify({ event: 'assets.published', count: files.length }));
  }
  await syncCatalogCovers(process.argv.includes('--prune'));
}

publish()
  .catch((error) => {
    logException('assets.publish-failed', error);
    process.exitCode = 1;
  })
  .finally(() => database.$disconnect());
