import 'server-only';
import { randomUUID } from 'node:crypto';
import { createWorld, migrateDatabase } from '@workflow/world-postgres';
import { nodeHttpFetch } from '@workflow/world/node-http.js';
import { database } from '@/prisma/database';
import { setWorld } from 'workflow/runtime';
import { logException } from '@/logger';

const state = globalThis as typeof globalThis & {
  storyWorker?: Promise<void>;
  storyWorkerToken?: string;
};

async function boot() {
  const connectionString = process.env.DATABASE_URL!;
  // Both the SQL migration and the queue's start() can consume and drop a pg-boss schema.
  const [row] = await database.$queryRaw<
    { exists: boolean }[]
  >`SELECT to_regnamespace('pgboss') IS NOT NULL AS "exists"`;
  if (row.exists) throw new Error('Cannot start Workflow in a database with pgBoss installed.');
  if (process.env.BYPAGE_WORKFLOW_MIGRATED !== '1') await migrateDatabase(connectionString);
  const world = createWorld({ connectionString });
  setWorld(world);
  // Queue deliveries go only to this process. The SDK's public flow endpoint has no
  // built-in authentication for a self-hosted Postgres World.
  const token = (state.storyWorkerToken = randomUUID());
  const url = 'http://127.0.0.1:' + (process.env.PORT || '4173') + '/.well-known/workflow/v1/flow';
  world.registerHandler('__wkf_workflow_', async (request) => {
    const headers = new Headers(request.headers);
    headers.set('x-bypage-worker', token);
    return nodeHttpFetch(url, {
      method: 'POST',
      headers,
      body: new Uint8Array(await request.arrayBuffer()),
      signal: request.signal,
    });
  });
  await world.start();
  const { resumePending } = await import('@/fiction/turns');
  async function sweep() {
    try {
      await resumePending();
    } catch (error) {
      logException('fiction.pending', error);
    } finally {
      setTimeout(sweep, 30000).unref();
    }
  }
  void sweep();
}
export function startStoryWorker() {
  return (state.storyWorker ??= boot().catch((error) => {
    delete state.storyWorker;
    delete state.storyWorkerToken;
    logException('fiction.worker.start', error);
    throw error;
  }));
}
