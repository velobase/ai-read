// npm run fiction:trace -- "我问她今天几号" "我去楼下"  （真实模型，会计费）
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { appendFileSync, mkdirSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { createInterface } from 'node:readline/promises';
import { setImmediate } from 'node:timers/promises';
import { parseArgs } from 'node:util';
import { BACKGROUND_CONTEXT as ctx } from '@earendil-works/chord/context';
import { createRegistry, Harness } from '@earendil-works/pi-durable';
import { InMemoryTelemetryContext } from '@earendil-works/pi-telemetry';
import { renderTrace } from '@earendil-works/pi-telemetry/render';
import pg from 'pg';
import { postgresStorage } from 'chord-postgres/pi-durable';
import { PrismaPg } from '@prisma/adapter-pg';
import { PrismaClient } from '../prisma/generated/client';
import type { FictionMove } from '../api-client/fiction';

const { values, positionals: actions } = parseArgs({
  allowPositionals: true,
  options: {
    full: { type: 'boolean' },
    interactive: { type: 'boolean', short: 'i' },
    excerpt: { type: 'string' },
    story: { type: 'string' },
    lang: { type: 'string', default: 'zh' },
  },
});
if (values.story && values.excerpt)
  throw new Error('请用 --story 选择互动小说，或用 --excerpt 提供续写原文。');
if (values.lang !== 'zh' && values.lang !== 'en') throw new Error('--lang zh 或 --lang en');
if (!process.env.AI_API_KEY) throw new Error('请在 .env 配置 AI_API_KEY。');
if (!process.env.DATABASE_URL) throw new Error('请在 .env 配置本机 DATABASE_URL。');
const connection = new URL(process.env.DATABASE_URL);
if (
  !['localhost', '127.0.0.1', '[::1]'].includes(connection.hostname) ||
  connection.searchParams.has('host')
)
  throw new Error('单机追踪只使用本机 PostgreSQL。');
const schema = 'trace_' + randomUUID().replaceAll('-', '');

async function* inputs() {
  yield* actions;
  if (actions.length && !values.interactive) return;
  const reader = createInterface({ input: process.stdin, output: process.stdout });
  try {
    for (;;) {
      const action = (
        await reader.question('输入「继续」、续写方向或已有选项编号，直接回车退出 > ')
      ).trim();
      if (!action) return;
      yield action;
    }
  } finally {
    reader.close();
  }
}

const run = randomUUID();
const folder = resolve('work/fiction-traces');
mkdirSync(folder, { recursive: true, mode: 0o700 });
const file = join(folder, run + '.jsonl');
const started = performance.now();
let turn = 0;
const elapsed = (from: number) => Math.round(performance.now() - from);
function log(event: string, data: unknown, summary?: string) {
  const entry = { run, turn, ms: elapsed(started), event, data };
  appendFileSync(file, JSON.stringify(entry) + '\n', { mode: 0o600 });
  if (values.full || summary)
    console.log(
      `[${turn} +${entry.ms}ms] ${event}`,
      values.full ? JSON.stringify(data, null, 2) : summary,
    );
}

// 只在本进程截取最终请求体。Pi 的 span 本身没有正文，后台 Agent 和向量请求也经过这里。
const network = globalThis.fetch;
const pending: Promise<void>[] = [];
let request = 0;
let actionId: string;
let traceFailed = false;
let cost = 0;
let priced = 0;
// OpenRouter 的流式用量在结尾。只计供应商返回的 cost，不累加 Pi 的估算。
function recordUsage(id: number, name: string, raw: string) {
  const payload = raw.trimStart().startsWith('{')
    ? raw
    : raw
        .split('\n')
        .reverse()
        .find((line) => line.startsWith('data:') && line.includes('"usage"'))
        ?.slice(5);
  if (!payload) return;
  const { usage, provider, id: responseId } = JSON.parse(payload);
  if (!usage) return;
  if (typeof usage.cost === 'number') {
    cost += usage.cost;
    priced++;
  }
  log(
    'model.usage',
    { id, name, responseId, provider, usage },
    `#${id} · 输入 ${usage.prompt_tokens} · 输出 ${usage.completion_tokens ?? 0} · 其中推理 ${usage.completion_tokens_details?.reasoning_tokens ?? '未知'} · ${usage.cost == null ? '未返回费用' : '$' + usage.cost}`,
  );
}

const capture: typeof fetch = async (input, init) => {
  const req = new Request(input, init);
  const body = await req.clone().json();
  const requestId = req.headers.get('x-request-id');
  const name =
    body.response_format?.json_schema.name ??
    (Array.isArray(body.input)
      ? requestId === actionId
        ? 'embedding.query'
        : 'embedding.index'
      : null);
  if (!name) throw new Error('未知的模型请求路径 ' + new URL(req.url).pathname);
  const id = ++request;
  const start = performance.now();
  log('model.input', { id, name, requestId, body }, `#${id} ${name} · ${body.model}`);
  const user = body.messages && JSON.parse(body.messages.at(-1).content);
  if (name === 'fiction_turn') {
    const { through, records, unrecorded, memories, lastScene } = user.branch;
    const recalled = memories.map((m: { number: number }) => m.number);
    log(
      'writer.context',
      {
        through,
        records: records.length,
        recalled,
        unrecorded,
        lastScene: lastScene.number,
        opportunity: user.opportunity,
      },
      `记忆到第 ${through} 回 · ${records.length} 条记录 · 召回 [${recalled}] · 待整理 ${unrecorded.length} · 提议 ${user.opportunity ? '有' : '无'}`,
    );
  }
  if (name === 'fiction_initiative') log('initiative.trigger', user.reason, user.reason);
  try {
    const res = await network(req);
    // 旁路读取副本，首字不必等到整段 SSE 结束。
    pending.push(
      res
        .clone()
        .text()
        .then((raw) => {
          log(
            'model.output',
            { id, name, status: res.status, ms: elapsed(start), raw },
            `#${id} ${name} · HTTP ${res.status} · ${elapsed(start)}ms`,
          );
          if (res.ok) recordUsage(id, name, raw);
        })
        .catch((error) => {
          traceFailed = true;
          log('capture.error', { id, name, error: describe(error) }, String(error));
        }),
    );
    return res;
  } catch (error) {
    log('model.error', { id, name, error: describe(error) });
    throw error;
  }
};

function describe(error: unknown): unknown {
  if (!(error instanceof Error)) return error;
  return {
    ...error,
    name: error.name,
    message: error.message,
    stack: error.stack,
    cause: describe(error.cause),
  };
}

// waitForIdle 不包含后台任务。每次重新读队列，直到记事衍生的提议和索引也已完成。
async function drain(harness: Harness) {
  for (;;) {
    const { tasks } = await harness.inspect(ctx);
    if (!tasks.length) return;
    for (const task of tasks) {
      if (task.state.kind === 'blocked') throw new Error('Pi 任务阻塞', { cause: task });
    }
    await Promise.all(tasks.map(({ record }) => harness.waitForTask(record.id, ctx)));
  }
}

const telemetry = new InMemoryTelemetryContext();
let previousTrace: string | undefined;
async function flushTrace() {
  await Promise.all(pending.splice(0));
  // waitForTask 等到事务提交。Pi 在任务回调返回后才将 span 标记为可查询。
  while (telemetry.getSpans().some((span) => !span.settled)) await setImmediate();
  // 每个行动独立开启一条根 trace。上轮后台任务已排空。
  const [trace] = (await telemetry.findTraces({ limit: 1 })).traces;
  if (!trace || trace.traceId === previousTrace) return;
  previousTrace = trace.traceId;
  const ai = trace.spans.find((s) => s.name === 'pi.ai.request');
  const chunk = ai?.events.find((event) => event.name === 'pi.ai.first_chunk');
  if (chunk)
    log(
      'pi.first_chunk',
      { ms: chunk.timeMs },
      `从模型请求到首个数据块 ${Math.round(chunk.timeMs)}ms`,
    );
  log('pi.trace', trace, '\n' + renderTrace(trace.spans));
  if (trace.spans.some((s) => s.name === 'pi.durable.phase' && s.status.status === 'error'))
    traceFailed = true;
}
async function play(db: PrismaClient) {
  const { storiesFor } = await import('../fiction/index');
  const { createStoryModels } = await import('../fiction/pi/models');
  const { storyExtension, readBranch } = await import('../fiction/pi/extension');
  const { conversationOf } = await import('../fiction/pi/harness');
  const { readMemory, noteByTurn, openWorld } = await import('../fiction/memory/world');
  const { opportunityFor } = await import('../fiction/agents/director');
  const { languageOf } = await import('../fiction/stories');
  const registry = createRegistry();
  registry.install(storyExtension((id) => harness.commit((tx) => readBranch(tx, id), ctx)));
  const harness: Harness = await Harness.open(
    await postgresStorage({ connection: connection.href, schema, owner: 'stories' }, ctx),
    {
      registry,
      telemetry,
      models: await createStoryModels(),
      settings: { compaction: { enabled: false }, stream: { maxRetries: 0 } },
      onReport: (report) =>
        log('pi.report', { ...report, error: describe(report.error) }, report.kind),
    },
    ctx,
  );
  Object.assign(globalThis, { leafFiction: Promise.resolve(harness) });
  try {
    const engine = storiesFor({ userId: null, guestHash: run }, { canGenerate: true });
    const language = languageOf.parse(values.lang);
    const initial = values.story
      ? await engine.startStory(values.story, language, randomUUID())
      : await engine.start(
          {
            bookId: run,
            bookTitle: language === 'zh' ? '末班渡船' : 'The Last Ferry',
            chapterId: 'chapter-1',
            chapterTitle: language === 'zh' ? '第一章' : 'Chapter One',
            paragraphId: 'p1',
            excerpt:
              values.excerpt?.trim() ||
              (language === 'zh'
                ? '末班渡船离岸后，闻秋发现自己的车票上多了个地址。她走上甲板，想问问卖票的老人。'
                : 'After the last ferry pulled away, Wen found an unfamiliar address on her ticket. She went up on deck to ask the man who had sold it to her.'),
          },
          language,
          randomUUID(),
        );
    const session = await engine.open(initial.save.id);
    const save = await db.storySave.findUniqueOrThrow({ where: { id: initial.save.id } });
    const conversation = await conversationOf(save);
    let head = initial.turns[0];
    log('opening', initial, head.content + '\n' + head.choices.join(' / '));
    for await (const text of inputs()) {
      turn++;
      actionId = randomUUID();
      const move: FictionMove = {
        sessionId: save.id,
        headId: head.id,
        actionId,
        ...(head.choices.length && /^[1-3]$/.test(text) ? { choice: Number(text) - 1 } : { text }),
      };
      const start = performance.now();
      log('action', move, move.choice === undefined ? text : head.choices[move.choice]);
      let first: number | undefined;
      const next = await session.advance(move, (content) => {
        if (first === undefined) {
          first = elapsed(start);
          log('writer.first_text', { ms: first, content }, `从提交行动到首次正文预览 ${first}ms`);
        }
      });
      head = next.turns.at(-1)!;
      const foreground = elapsed(start);
      if (first === undefined)
        log(
          'writer.first_text',
          { ms: foreground, source: 'committed' },
          foreground + 'ms（直接提交）',
        );
      assert.equal(head.number, turn);
      log(
        'committed',
        { head, foreground, first },
        head.content + '\n' + (head.ending ?? head.choices.join(' / ')),
      );
      await drain(harness);
      const state = await harness.commit(async (tx) => {
        const { quiet, lastInitiative } = await openWorld(tx, conversation.id);
        return {
          memory: await readMemory(tx, conversation.id),
          opportunity: await opportunityFor(tx, conversation.id, head.id),
          quiet,
          lastInitiative,
        };
      }, ctx);
      const note = await harness.snapshot(noteByTurn, conversation.id, head.id, ctx);
      log('memory', { note, ...state }, JSON.stringify(note));
      log(
        'initiative',
        {
          quiet: state.quiet,
          lastInitiative: state.lastInitiative,
          opportunity: state.opportunity,
        },
        state.opportunity
          ? JSON.stringify(state.opportunity)
          : state.lastInitiative === turn
            ? '已触发，未采纳提议'
            : `未触发 · 连续平静 ${state.quiet ?? 0} 轮`,
      );
      const indexed = await db.storyEmbedding.count();
      await flushTrace();
      log(
        'done',
        { indexed, foreground, total: elapsed(start) },
        `向量 ${indexed} 条 · 前台 ${foreground}ms · 含后台 ${elapsed(start)}ms`,
      );
      if (traceFailed) throw new Error('Pi 任务或响应记录失败，请查看本轮日志');
      assert.equal(state.memory.through, head.number, '记忆未追上已提交的回合');
      assert.equal(indexed, head.number, '向量索引未覆盖全部已提交的续写');
      if (head.ending) break;
    }
  } finally {
    await harness.close(ctx);
    await flushTrace();
    log('pi.metrics', telemetry.getMetrics());
    log(
      'bill',
      { requests: request, priced, usd: cost },
      `${priced}/${request} 次请求返回费用，合计 $${cost.toFixed(8)}`,
    );
  }
}

async function main() {
  log('start', { file, story: values.story, language: values.lang }, '真实付费调用 · 日志 ' + file);
  // Web 进程持有 leaf_fiction 的独占锁。仅隔离本次的存档、向量和 Pi 写入。
  const sql = new pg.Client({ connectionString: connection.href });
  await sql.connect();
  const db = new PrismaClient({
    adapter: new PrismaPg(
      {
        connectionString: connection.href,
        options: '-c search_path=' + schema + ',public',
      },
      { schema },
    ),
  });
  try {
    await sql.query(`CREATE SCHEMA "${schema}"`);
    try {
      await sql.query(`
        CREATE VIEW "${schema}"."Story" AS SELECT * FROM public."Story";
        CREATE VIEW "${schema}"."StoryRevision" AS SELECT * FROM public."StoryRevision";
        CREATE TABLE "${schema}"."StorySave" (LIKE public."StorySave" INCLUDING ALL);
        CREATE TABLE "${schema}"."StoryEmbedding" (LIKE public."StoryEmbedding" INCLUDING ALL);
        CREATE TABLE "${schema}"."StoryModel" (LIKE public."StoryModel" INCLUDING ALL);
        INSERT INTO "${schema}"."StoryModel" SELECT * FROM public."StoryModel";
      `);
      Object.assign(globalThis, { readerDatabase: db });
      globalThis.fetch = capture;
      await play(db);
    } finally {
      globalThis.fetch = network;
      await db.$disconnect();
      await sql.query(`DROP SCHEMA "${schema}" CASCADE`);
    }
  } finally {
    await sql.end();
  }
}

await main().catch((error) => {
  log('error', describe(error));
  console.error(error);
  process.exitCode = 1;
});
