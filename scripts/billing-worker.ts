import { createServer } from 'node:http';
import { hostname } from 'node:os';
import { randomUUID } from 'node:crypto';
import { Queue, Worker, type Job } from 'bullmq';
import { logException } from '@/logger';
import { database } from '@/prisma/database';
import { sweep } from '@/lib/server/billing/worker';
import { flushAppsFlyer } from '@/lib/server/appsflyer-outbox';
import {
  hourlyReconciliation,
  runReconciliation,
  scanPayments,
} from '@/lib/server/billing/reconciliation';

const instance = hostname() + '-' + randomUUID();
const port = Number(process.env.PORT || 3010);
let stopping = false;
let heartbeat = 0;
const schedules = [
  { name: 'settlement', pattern: '* * * * *' },
  { name: 'order-compensation', pattern: '*/10 * * * *' },
  { name: 'payment-reconciliation', pattern: '0 * * * *' },
];
const options = {
  attempts: 5,
  backoff: { type: 'exponential', delay: 5000 },
  removeOnComplete: true,
  removeOnFail: true,
};
const report = (event: string, error: unknown, job?: Job) =>
  logException('billing.worker.' + event, error, {
    instance,
    jobId: job?.id,
    name: job?.name,
    attempt: job?.attemptsMade,
  });
function connection() {
  if (!process.env.BILLING_REDIS_URL || !process.env.DATABASE_URL)
    throw new Error('Billing requires BILLING_REDIS_URL and DATABASE_URL');
  const url = new URL(process.env.BILLING_REDIS_URL);
  if (!['redis:', 'rediss:'].includes(url.protocol))
    throw new Error('Invalid billing Redis protocol');
  return {
    host: url.hostname,
    port: Number(url.port || 6379),
    db: Number(url.pathname.slice(1) || 0),
    username: decodeURIComponent(url.username) || undefined,
    password: decodeURIComponent(url.password) || undefined,
    ...(url.protocol === 'rediss:' ? { tls: { servername: url.hostname } } : {}),
    maxRetriesPerRequest: null,
  };
}
async function dispatch(queue: Queue) {
  await database.$executeRaw`UPDATE billing_reconcile SET state='queued',lease_id=NULL,lease_until=NULL,dispatch_after=now(),updated_at=now(),detail='Recovering interrupted check'
 WHERE state='running' AND lease_until<=now()`;
  // Short renewable delivery claims avoid a Redis round trip under a SQL lock.
  // A job lost before/after addBulk will be reoffered under its original UUID.
  const waiting = await database.$queryRaw<
    { id: string; kind: string }[]
  >`UPDATE billing_reconcile SET dispatch_after=now()+interval '2 minutes'
 WHERE id IN (SELECT id FROM billing_reconcile WHERE state='queued' AND dispatch_after<=now()
 ORDER BY (kind='manual') DESC,dispatch_after,created_at LIMIT 100 FOR UPDATE SKIP LOCKED) RETURNING id,kind`;
  if (waiting.length)
    await queue.addBulk(
      waiting.map(({ id, kind }) => ({
        name: kind,
        data: { id },
        opts: {
          ...options,
          jobId: id,
          priority: kind === 'manual' ? 1 : kind === 'channel' ? 3 : 5,
        },
      })),
    );
}

async function main() {
  const redis = connection();
  const control = new Queue('leafread-billing-schedule', { connection: redis });
  const requests = new Queue('leafread-billing-reconcile', { connection: redis });
  for (const q of [control, requests]) q.on('error', (error) => report(q.name, error));
  const health = createServer((req, res) => {
    const ready = Date.now() - heartbeat < 45000 && !stopping;
    const status = req.url === '/live' ? 200 : req.url === '/ready' ? (ready ? 200 : 503) : 404;
    res.writeHead(status, { 'Cache-Control': 'no-store' }).end(status === 200 ? 'ok' : 'not ready');
  });
  health.on('error', (error) => {
    report('health', error);
    process.exit(1);
  });
  health.listen(port, '0.0.0.0');
  async function register() {
    for (const { name, pattern } of schedules)
      await control.upsertJobScheduler(
        name,
        { pattern, tz: 'UTC' },
        { name, data: {}, opts: options },
      );
  }
  const scheduled = new Worker(
    control.name,
    async (job) => {
      switch (job.name) {
        case 'settlement':
          return sweep();
        case 'order-compensation':
          return scanPayments();
        case 'payment-reconciliation':
          return hourlyReconciliation();
        default:
          throw new Error('Unknown billing schedule ' + job.name);
      }
    },
    { connection: redis, concurrency: 1 },
  );
  const verifier = new Worker<{ id: string }>(
    requests.name,
    async (job) => {
      if (job.data.id !== job.id) throw new Error('Invalid reconciliation identity');
      await runReconciliation(job.data.id, job.attemptsMade + 1 >= (job.opts.attempts || 1));
    },
    { connection: redis, concurrency: 3 },
  );
  for (const w of [scheduled, verifier]) {
    w.on('error', (error) => report(w.name, error));
    w.on('failed', (job, error) => report('attempt', error, job));
    w.on('stalled', (id) => report('stalled', new Error('Stalled BullMQ job ' + id)));
  }
  scheduled.on('completed', (job) =>
    console.info(
      JSON.stringify({
        event: 'billing.schedule.completed',
        instance,
        name: job.name,
        jobId: job.id,
      }),
    ),
  );
  let next: NodeJS.Timeout | undefined;
  let activity: Promise<void> | undefined;
  let attribution: Promise<void> | undefined;
  let started = false;
  async function tick() {
    try {
      if (!started || (await control.getJobSchedulersCount()) !== schedules.length)
        await register();
      if (!started) {
        for (const { name } of schedules)
          await control.add(
            name,
            {},
            { ...options, jobId: 'boot-' + name + '-' + Math.floor(Date.now() / 60000) },
          );
        started = true;
      }
      if (!scheduled.isRunning() || !verifier.isRunning())
        throw new Error('Billing consumer not running');
      await dispatch(requests);
      // Attribution latency must not delay payment reconciliation or health checks.
      if (!stopping && !attribution)
        attribution = flushAppsFlyer(() => stopping)
          .catch((error) => report('appsflyer', error))
          .finally(() => {
            attribution = undefined;
          });
      if (Date.now() - heartbeat >= 15000 && !stopping) {
        await requests.getJobCounts('waiting', 'active');
        await database.$executeRaw`INSERT INTO billing_worker_heartbeat(name,instance) VALUES('billing',${instance})
     ON CONFLICT(name) DO UPDATE SET heartbeat=now(),instance=EXCLUDED.instance`;
        if (!heartbeat)
          console.info(
            JSON.stringify({
              event: 'billing.worker.ready',
              instance,
              queues: [control.name, requests.name],
              schedules,
            }),
          );
        heartbeat = Date.now();
      }
    } catch (error) {
      report('dispatch', error);
    } finally {
      if (!stopping)
        next = setTimeout(() => {
          activity = tick();
        }, 5000);
    }
  }
  async function close() {
    if (stopping) return;
    stopping = true;
    clearTimeout(next);
    await activity;
    await attribution;
    await Promise.all([scheduled.close(), verifier.close()]);
    await Promise.all([control.close(), requests.close()]);
    await database.$executeRaw`DELETE FROM billing_worker_heartbeat WHERE instance=${instance}`;
    await database.$disconnect();
    health.close();
  }
  for (const signal of ['SIGTERM', 'SIGINT'])
    process.once(signal, () => {
      void close()
        .then(() => process.exit(0))
        .catch((error) => {
          report('close', error);
          process.exit(1);
        });
    });
  await Promise.all([
    control.waitUntilReady(),
    requests.waitUntilReady(),
    scheduled.waitUntilReady(),
    verifier.waitUntilReady(),
  ]);
  activity = tick();
}
main().catch((error) => {
  report('startup', error);
  process.exit(1);
});
