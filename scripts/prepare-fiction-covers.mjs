import { createHash } from 'node:crypto';
import { readdir, readFile, writeFile } from 'node:fs/promises';

const root = new URL('../public/fiction/', import.meta.url);
const covers = {};
for (const file of (await readdir(root)).sort()) {
  if (!/^[a-zA-Z0-9_-]+\.jpg$/.test(file)) continue;
  const digest = createHash('sha256')
    .update(await readFile(new URL(file, root)))
    .digest('hex');
  covers[`/fiction/${file}`] = `fiction/${digest}/${file}`;
}
if (!Object.keys(covers).length) throw new Error('No public fiction covers found');
await writeFile(
  new URL('../fiction/covers.json', import.meta.url),
  JSON.stringify(covers, null, 2) + '\n',
);
