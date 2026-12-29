import { continuationDirection } from '@/api-client/fiction';
import {
  defineDoc,
  defineTask,
  type ConversationId,
  type Cursor,
  type EntryId,
  type Tx,
} from '@earendil-works/pi-durable';
import { toSql } from 'pgvector';
import { z } from 'zod';
import { Prisma } from '@/prisma/generated/client';
import { database as db } from '@/prisma/database';
import { logException } from '@/logger';
import { verifySave } from '../binding';
import { noteByTurn, type readMemory } from './world';
import { sceneContext, sceneOf, type Episode } from '../scene';

const vectors = z.object({
  data: z.array(
    z.object({
      index: z.number().int().nonnegative(),
      embedding: z.array(z.number()).nonempty(),
    }),
  ),
});

async function embed(
  model: string,
  baseUrl: string,
  input: string[],
  requestId: string,
  signal?: AbortSignal,
) {
  const apiKey =
    process.env.OPENROUTER_API_KEY ||
    (process.env.AI_BASE_URL && new URL(process.env.AI_BASE_URL).origin === 'https://openrouter.ai'
      ? process.env.AI_API_KEY
      : undefined);
  const url = new URL(baseUrl.replace(/\/+$/, '') + '/embeddings');
  if (!apiKey || url.origin !== 'https://openrouter.ai')
    throw new Error('请配置 OpenRouter 嵌入服务。');
  const response = await fetch(url, {
    signal,
    method: 'POST',
    redirect: 'error',
    cache: 'no-store',
    headers: {
      'Content-Type': 'application/json',
      Authorization: 'Bearer ' + apiKey,
      'X-Request-Id': requestId,
    },
    body: JSON.stringify({ model, input, encoding_format: 'float' }),
  });
  const body = await response.text();
  try {
    if (!response.ok) throw new Error('OpenRouter embeddings HTTP ' + response.status);
    const { data } = vectors.parse(JSON.parse(body));
    data.sort((a, b) => a.index - b.index);
    if (
      data.length !== input.length ||
      data.some(
        (row, i) =>
          row.index !== i ||
          row.embedding.length !== data[0].embedding.length ||
          !row.embedding.some(Boolean),
      )
    )
      throw new Error('OpenRouter 嵌入结果与输入不匹配。');
    return data.map(({ embedding }) => toSql(embedding)!);
  } catch (error) {
    throw new Error('嵌入请求失败。', {
      cause: {
        error,
        status: response.status,
        headers: Object.fromEntries(response.headers),
        body,
      },
    });
  }
}

function embeddingModel() {
  return db.storyModel.findUniqueOrThrow({
    where: { id: 'fiction-embedding' },
    select: { model: true, baseUrl: true },
  });
}

type EmbeddingModel = Awaited<ReturnType<typeof embeddingModel>>;
type IndexText = (turn: Episode['turn']) => Promise<string>;

async function writeMissing(
  { model, baseUrl }: EmbeddingModel,
  scenes: Episode[],
  indexText: IndexText,
  requestId: string,
  signal: AbortSignal,
) {
  const existing = await db.storyEmbedding.findMany({
    where: { model, turnId: { in: scenes.map(({ turn }) => turn.id) } },
    select: { turnId: true },
  });
  const indexed = new Set(existing.map((row) => row.turnId));
  const missing = scenes.filter(({ turn }) => !indexed.has(turn.id));
  if (!missing.length) return;
  const rows = await embed(
    model,
    baseUrl,
    await Promise.all(missing.map(({ turn }) => indexText(turn))),
    requestId,
    signal,
  );
  const values = missing.map(
    ({ turn }, i) => Prisma.sql`(${turn.id}, ${model}, ${rows[i]}::vector)`,
  );
  await db.$executeRaw`INSERT INTO "StoryEmbedding" ("turnId", model, embedding)
      VALUES ${Prisma.join(values)} ON CONFLICT ("turnId",model) DO NOTHING`;
}

// 分支可能并发补建共享前缀。等同一写进程内重叠的批次落库，再查询哪些还需要付费。
const indexing = new Map<string, Promise<void>>();

async function indexPage(
  config: EmbeddingModel,
  scenes: Episode[],
  indexText: IndexText,
  requestId: string,
  signal: AbortSignal,
) {
  if (!scenes.length) return;
  const keys = scenes.map(({ turn }) => config.model + ':' + turn.id);
  for (;;) {
    const busy = keys.find((key) => indexing.has(key));
    if (!busy) break;
    await indexing.get(busy);
  }
  const work = writeMissing(config, scenes, indexText, requestId, signal);
  for (const key of keys) indexing.set(key, work);
  try {
    await work;
  } finally {
    for (const key of keys) indexing.delete(key);
  }
}

// 分支从自己的切点重新核对索引，不能继承母线在切点以后的进度。
const progress = defineDoc<{ model: string; through?: EntryId }>({
  kind: 'leafread.indexProgress',
  version: 1,
  scope: 'conversation',
  history: 'latest',
  fork: 'initial',
  initial: () => ({ model: '' }),
  checkpointWhen: () => true,
});

export const IndexSceneTask = defineTask<
  { maxEntryId: EntryId; turnId: string },
  { phase: 'index' },
  null
>({
  name: 'leafread.indexScene',
  version: 1,
  initial: () => ({ phase: 'index' }),
  phases: {
    async index(task, runtime, context) {
      const { maxEntryId, turnId } = task.input;
      let config: EmbeddingModel;
      try {
        const save = await db.storySave.findUniqueOrThrow({
          where: { conversationId: BigInt(task.conversationId) },
        });
        await verifySave(runtime, save, context);
        config = await embeddingModel();
        const saved = await runtime.snapshot(progress, task.conversationId, context);
        const minEntryId = saved?.model === config.model ? saved.through : undefined;
        if (minEntryId === undefined || minEntryId < maxEntryId) {
          // 上下界都包含在内。首次运行和切换模型会扫描历史，平时只读新增部分。
          let cursor: Cursor | undefined;
          do {
            const page = await runtime.entries({ minEntryId, maxEntryId }, 64, cursor, context);
            // 第 0 段可能是整章原文，始终直接提供给作者，不参与向量检索或嵌入。
            const scenes = page.items
              .filter((entry) => entry.id !== minEntryId)
              .map(sceneOf)
              .filter((scene): scene is Episode => scene !== null && scene.turn.number > 0);
            await indexPage(
              config,
              scenes,
              async (turn) => {
                const note = await runtime.snapshot(
                  noteByTurn,
                  task.conversationId,
                  turn.id,
                  context,
                );
                const action =
                  save.source === null ? turn.action : continuationDirection(turn.action);
                return [action, note?.note?.sceneSummary || turn.content]
                  .filter(Boolean)
                  .join('\n');
              },
              turnId,
              runtime.signal,
            );
            cursor = page.next;
          } while (cursor);
        }
      } catch (error) {
        logException('fiction.indexScene', error, {
          requestId: turnId,
          taskId: task.id,
          conversationId: task.conversationId,
        });
        if (runtime.signal.aborted) throw error;
        const message = error instanceof Error ? error.message : String(error);
        await runtime.commit(
          () => ({ status: 'terminal', outcome: { status: 'failed', error: { message } } }),
          context,
        );
        return;
      }
      // 崩溃时可以重放：已落库的向量会被跳过。较早发出的任务不能回退进度。
      await runtime.commit(async (tx) => {
        const saved = await tx.doc(progress, task.conversationId);
        if (saved.through === undefined || saved.through <= maxEntryId) {
          saved.model = config.model;
          saved.through = maxEntryId;
        }
        return { status: 'terminal', outcome: { status: 'completed', result: null } };
      }, context);
    },
  },
  async abort(_task, runtime, context) {
    await runtime.commit(() => ({ status: 'terminal', outcome: { status: 'aborted' } }), context);
  },
});

export async function scheduleIndex(tx: Tx, conversationId: ConversationId, scene: Episode) {
  // 仅为已提交的续写建立索引，读取原文不调用计费服务。
  if (scene.turn.number === 0) return;
  await tx.createTask(
    IndexSceneTask,
    { maxEntryId: scene.entryId, turnId: scene.turn.id },
    { conversationId, ownership: { kind: 'conversation' }, background: true },
  );
}

async function matches(
  past: Episode[],
  queryText: string,
  requestId: string,
  signal: AbortSignal | undefined,
) {
  const { model, baseUrl } = await embeddingModel();
  const ids = past.map((e) => e.turn.id);
  const available = await db.storyEmbedding.findFirst({
    where: { model, turnId: { in: ids } },
    select: { turnId: true },
  });
  if (!available) return new Set<string>();
  const [query] = await embed(model, baseUrl, [queryText], requestId, signal);
  // 在可见场景中按本次距离分布取相关项。先限定范围，未选的剧情不参与排序。
  const found = await db.$queryRaw<{ turnId: string }[]>`
    WITH ranked AS (
      SELECT "turnId", embedding <=> ${query}::vector AS distance
      FROM "StoryEmbedding"
      WHERE model = ${model} AND "turnId" IN (${Prisma.join(ids)})
    ), stats AS (
      SELECT min(distance) AS best, avg(distance) - stddev_pop(distance) AS cutoff FROM ranked
    )
    SELECT "turnId" FROM ranked, stats WHERE distance <= greatest(best, cutoff)
  `;
  return new Set(found.map((row) => row.turnId));
}

// 译文和模型摘要可能改变暗号拼写。直接从本线读者的原话中提取标识，
// 连同原句交给叙述者，以便区分改口、转述、猜测和真正生效的约定。
function readerLiterals(text: string | null, turn: number) {
  if (!text) return [];
  const identifiers = text.match(/[A-Za-z0-9]+(?:[._:/-][A-Za-z0-9]+)*/g) ?? [];
  const spellings = new Set(
    identifiers.filter(
      (id) => /[a-z]/i.test(id) && (/\d/.test(id) || /^[A-Z][A-Z._:/-]+$/.test(id)),
    ),
  );
  for (const match of text.matchAll(/“([^”]+)”|「([^」]+)」|"([^"]+)"/gu)) {
    spellings.add(match[1] ?? match[2] ?? match[3]);
  }
  return spellings.size ? [{ turn, originalAction: text, spellings: [...spellings] }] : [];
}

export async function recall(
  memory: Awaited<ReturnType<typeof readMemory>>,
  episodes: Episode[],
  intent: { action: string } | { readerDirection: string | null },
  summary: string | undefined,
  requestId: string,
  signal: AbortSignal | undefined,
) {
  signal?.throwIfAborted();
  const last = episodes.at(-1)!.turn;
  const isContinuation = 'readerDirection' in intent;
  // 仅在书内自然续写时用最近一段的内容检索，小说里的「继续」仍然是玩家行动。
  const queryText = isContinuation
    ? (intent.readerDirection ?? summary ?? (last.number > 0 ? last.content : ''))
    : intent.action;
  // 已整理的场景才参与召回。后台仍在处理的原文完整衔接到最新一轮，无需等待检索命中。
  // 原文始终作为叙述视角的依据，只发送一次。
  const past = episodes.slice(1, Math.min(memory.through + 1, last.number));
  const query = queryText.toLowerCase();
  const mentioned = new Set(
    memory.records
      .filter(({ subject, key, value }) =>
        [subject, key, value].some((term) => query.includes(term.toLowerCase())),
      )
      .map((record) => record.turn),
  );
  let related = new Set<string>();
  if (past.length) {
    try {
      related = await matches(past, queryText, requestId, signal);
    } catch (error) {
      // 索引暂时不可用时，精确事实、角色认知、上轮原文仍然有效。下一回合补齐索引。
      logException('fiction.recall', error, { requestId, turnId: last.id });
      if (signal?.aborted) throw error;
    }
  }
  signal?.throwIfAborted();
  const passage = ({ turn }: Episode) => sceneContext(turn, isContinuation);
  const literals = episodes.flatMap(({ turn }) => readerLiterals(turn.action, turn.number));
  if (!isContinuation) literals.push(...readerLiterals(intent.action, last.number + 1));
  return {
    ...memory,
    opening: last.number > 0 ? episodes[0].turn.content : undefined,
    unrecorded: episodes.slice(memory.through + 1, -1).map(passage),
    memories: past
      .filter(({ turn }) => related.has(turn.id) || mentioned.has(turn.number))
      .map(passage),
    lastScene: sceneContext(last, isContinuation),
    optionsJustOffered: isContinuation ? undefined : last.choices,
    readerLiterals: literals,
  };
}
