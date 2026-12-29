import { createServer } from 'node:http';
import { hostname } from 'node:os';
import { Queue, Worker, type Job } from 'bullmq';
import { database } from '@/prisma/database';
import { logException } from '@/logger';
import { current } from '@/lib/server/outreach/config';
import { planPage, materialize } from '@/lib/server/outreach/scheduler';
import { deliver } from '@/lib/server/outreach/delivery';
import { pollReceipts } from '@/lib/server/outreach/delivery-receipts';

const instance = hostname();
const names = {
  schedule: 'leafread-outreach-schedule',
  prepare: 'leafread-outreach-prepare',
  send: 'leafread-outreach-send',
};
const options = {
  attempts: 5,
  backoff: { type: 'exponential', delay: 2500 },
  removeOnComplete: true,
  removeOnFail: true,
};
const schedules = [
  { name: 'plan', every: 3000 },
  { name: 'outbox', every: 2000 },
  { name: 'receipts', every: 60000 },
];
const report = (event: string, error: unknown, job?: Job) =>
  logException('outreach.worker.' + event, error, {
    instance,
    queue: job?.queueName,
    jobId: job?.id,
    name: job?.name,
    attempt: job?.attemptsMade,
  });
function redis() {
  if (!process.env.OUTREACH_REDIS_URL || !process.env.DATABASE_URL)
    throw new Error('Outreach requires OUTREACH_REDIS_URL and DATABASE_URL');
  const url = new URL(process.env.OUTREACH_REDIS_URL);
  if (!['redis:', 'rediss:'].includes(url.protocol))
    throw new Error('Invalid outreach Redis protocol');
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

type Wake = { id: string; due: Date; priority: number };
type Data = { id: string };
const page = 500;
// Delayed BullMQ jobs wake up at the requested time. A dispatch lease, independent
// of the send lease, repairs a failed enqueue or loss of Redis without a dual write.
async function reserveTasks() {
  return database.$queryRaw<Wake[]>`
 WITH picked AS (
  SELECT id FROM outreach_job WHERE state='pending' AND dispatch_after<=now()
   AND due_at<=now()+interval '24 hours' ORDER BY context->>'priority',due_at,id LIMIT 500 FOR UPDATE SKIP LOCKED
 )
 UPDATE outreach_job j SET dispatch_after=greatest(j.due_at,now())+interval '1 minute'
 FROM picked WHERE j.id=picked.id RETURNING j.id,j.due_at AS due,
  CASE j.context->>'priority' WHEN 'p0' THEN 1 WHEN 'p1' THEN 2 ELSE 3 END AS priority`;
}
async function reserveDeliveries() {
  return database.$queryRaw<Wake[]>`
 WITH picked AS (
  SELECT id FROM outreach_delivery WHERE dispatch_after<=now() AND
    ((status='queued' AND due_at<=now()+interval '24 hours') OR (status='sending' AND lease_until<=now()))
   ORDER BY priority,due_at,id LIMIT 500 FOR UPDATE SKIP LOCKED
 )
 UPDATE outreach_delivery d SET dispatch_after=greatest(d.due_at,now())+interval '1 minute'
 FROM picked WHERE d.id=picked.id RETURNING d.id,d.due_at AS due,
  CASE WHEN d.is_test OR d.priority='p0' THEN 1 WHEN d.priority='p1' THEN 2 ELSE 3 END AS priority`;
}
async function enqueue(queue: Queue<Data>, rows: Wake[]) {
  if (!rows.length) return;
  await queue.addBulk(
    rows.map(({ id, due, priority }) => ({
      name: 'wake',
      data: { id },
      opts: {
        ...options,
        priority,
        jobId: id + '-' + due.getTime(),
        delay: Math.max(0, due.getTime() - Date.now()),
      },
    })),
  );
}
async function main() {
  const connection = redis();
  const control = new Queue(names.schedule, { connection });
  const prepare = new Queue<Data>(names.prepare, { connection });
  const send = new Queue<Data>(names.send, { connection });
  const queues = [control, prepare, send];
  for (const q of queues) q.on('error', (error) => report(q.name, error));
  let stopping = false;
  let lastOutbox = 0;
  let lastPlan = 0;
  let announced = false;
  function ready() {
    return !stopping && Date.now() - lastOutbox < 45000 && Date.now() - lastPlan < 60000;
  }
  const server = createServer((req, res) => {
    const status = req.url === '/live' ? 200 : req.url === '/ready' ? (ready() ? 200 : 503) : 404;
    res.writeHead(status, { 'Cache-Control': 'no-store' }).end(status === 200 ? 'ok' : 'not ready');
  });
  server.on('error', (error) => {
    report('health', error);
    process.exit(1);
  });
  server.listen(Number(process.env.PORT || 3010), '0.0.0.0');
  const planner = new Worker(
    control.name,
    async (job) => {
      switch (job.name) {
        case 'plan': {
          let more;
          do {
            more = await planPage();
            lastPlan = Date.now();
          } while (more && !stopping);
          break;
        }
        case 'outbox': {
          let full;
          do {
            const [tasks, deliveries] = await Promise.all([reserveTasks(), reserveDeliveries()]);
            await Promise.all([enqueue(prepare, tasks), enqueue(send, deliveries)]);
            full = tasks.length === page || deliveries.length === page;
            lastOutbox = Date.now();
          } while (full && !stopping);
          break;
        }
        case 'receipts':
          await pollReceipts((await current()).config);
          break;
        default:
          throw new Error('Unknown outreach schedule ' + job.name);
      }
    },
    { connection, concurrency: 3 },
  );
  const materializer = new Worker<Data>(
    prepare.name,
    async (job) => {
      if (!job.id?.startsWith(job.data.id + '-')) throw new Error('Invalid outreach task');
      await materialize(job.data.id);
    },
    { connection, concurrency: 4 },
  );
  const sender = new Worker<Data>(
    send.name,
    async (job) => {
      if (!job.id?.startsWith(job.data.id + '-')) throw new Error('Invalid delivery task');
      await deliver(job.data.id);
    },
    { connection, concurrency: 10 },
  );
  const workers = [planner, materializer, sender];
  for (const w of workers) {
    w.on('error', (error) => report(w.name, error));
    w.on('failed', (job, error) => report('failed', error, job));
    w.on('stalled', (id) => report('stalled', new Error(w.name + ' stalled job ' + id)));
  }
  const register = async () => {
    for (const { name, every } of schedules) {
      await control.upsertJobScheduler(name, { every }, { name, data: {}, opts: options });
    }
  };
  let heartbeat: NodeJS.Timeout | undefined;
  // BullMQ owns all scheduling. The watchdog only repairs scheduler definitions
  // after a Redis restart, and reports loss of a consumer to the readiness probe.
  async function observe() {
    try {
      if (workers.some((w) => !w.isRunning())) throw new Error('Outreach consumer not running');
      const definitions = await control.getJobSchedulers();
      if (schedules.some((s) => !definitions.some((d) => d.key === s.name))) await register();
      if (ready() && !announced) {
        announced = true;
        console.info(
          JSON.stringify({
            event: 'outreach.worker.ready',
            instance,
            queues: names,
            schedules,
            definitions: definitions.map((d) => d.key),
          }),
        );
      }
    } catch (error) {
      lastOutbox = 0;
      report('watchdog', error);
    } finally {
      if (!stopping) heartbeat = setTimeout(() => void observe(), 10000);
    }
  }
  async function close() {
    if (stopping) return;
    stopping = true;
    clearTimeout(heartbeat);
    await planner.close();
    await Promise.all([materializer.close(), sender.close()]);
    await Promise.all(queues.map((q) => q.close()));
    await database.$disconnect();
    server.close();
  }
  for (const signal of ['SIGINT', 'SIGTERM'])
    process.once(signal, () => {
      void close()
        .then(() => process.exit(0))
        .catch((error) => {
          report('close', error);
          process.exit(1);
        });
    });
  await Promise.all([...queues, ...workers].map((q) => q.waitUntilReady()));
  await register();
  await observe();
}
main().catch((error) => {
  report('startup', error);
  process.exit(1);
});
