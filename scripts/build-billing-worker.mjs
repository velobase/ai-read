import { build } from 'esbuild';
import { nodeFileTrace } from '@vercel/nft';
import { copyFile, mkdir, rm } from 'node:fs/promises';
import { dirname, join } from 'node:path';

const directory = 'dist/worker';
const entries = ['billing-worker', 'outreach-worker', 'publish-assets'];
await rm(directory, { recursive: true, force: true });
await build({
  entryPoints: entries.map((name) => 'scripts/' + name + '.ts'),
  outdir: directory,
  outExtension: { '.js': '.cjs' },
  platform: 'node',
  format: 'cjs',
  target: 'node22',
  bundle: true,
  packages: 'external',
  tsconfig: 'tsconfig.json',
  // Prisma's generated client uses its own module URL when locating its runtime.
  banner: { js: "const billingModuleURL=require('node:url').pathToFileURL(__filename).href" },
  define: { 'import.meta.url': 'billingModuleURL' },
  plugins: [
    {
      name: 'server-only',
      setup(b) {
        b.onResolve({ filter: /^server-only$/ }, () => ({
          path: 'server-only',
          namespace: 'billing',
        }));
        b.onLoad({ filter: /.*/, namespace: 'billing' }, () => ({ contents: '', loader: 'js' }));
      },
    },
  ],
});
// Include the actual production dependencies (including Prisma's dynamic WASM
// loader and BullMQ's optional ioredis driver) in the same immutable image.
const { fileList } = await nodeFileTrace(
  [...entries.map((name) => join(directory, name + '.cjs')), 'node_modules/ioredis/built/index.js'],
  {
    base: process.cwd(),
    processCwd: process.cwd(),
  },
);
for (const file of [
  'node_modules/bullmq/dist/cjs/index.js',
  'node_modules/web-push/src/index.js',
  'node_modules/ioredis/built/index.js',
  'node_modules/@prisma/client/runtime/query_compiler_fast_bg.postgresql.wasm-base64.mjs',
]) {
  if (!fileList.has(file)) throw new Error('Worker trace missing ' + file);
}
const files = [...fileList].filter((file) => file.startsWith('node_modules/'));
for (let i = 0; i < files.length; i += 64)
  await Promise.all(
    files.slice(i, i + 64).map(async (file) => {
      const dest = join(directory, file);
      await mkdir(dirname(dest), { recursive: true });
      await copyFile(file, dest);
    }),
  );
console.info('Billing and outreach workers and asset publisher built with ' + files.length + ' runtime files');
