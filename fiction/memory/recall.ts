import { continuationDirection } from '@/api-client/fiction';
import { toSql } from 'pgvector';
import { Prisma } from '@/prisma/generated/client';
import { database as db } from '@/prisma/database';
import { logException } from '@/logger';
import { embeddingModel, embedTexts } from '../provider';
import { withSave, type Memory, type Note } from './world';
import { sceneContext, type Episode } from '../scene';

// 在取配置和实际调用间可能发生模型切换。不同模型生成的向量不能共用一个检索空间。
async function embed(model: string, texts: string[], requestId: string) {
  const result = await embedTexts(texts, requestId);
  if (result.model !== model) throw new Error('嵌入模型已切换，需重新建立索引。');
  if (
    result.vectors.length !== texts.length ||
    result.vectors.some(
      (vector) =>
        vector.length !== result.vectors[0].length ||
        !vector.some(Boolean) ||
        !vector.every(Number.isFinite),
    )
  )
    throw new Error('嵌入服务返回的向量与输入不匹配。', { cause: result });
  return result.vectors.map((v) => toSql(v)!);
}

export async function indexScenes(
  saveId: string,
  episodes: Episode[],
  notes: Map<string, Note>,
  isContinuation: boolean,
  requestId: string,
) {
  // 第 0 段可能是整章原文，始终直接提供给作者，不参与向量检索或嵌入。
  const scenes = episodes.filter(({ turn }) => turn.number > 0 && notes.has(turn.id));
  if (!scenes.length) return;
  const model = await embeddingModel();
  const existing = await db.storyEmbedding.findMany({
    where: { model, turnId: { in: scenes.map(({ turn }) => turn.id) } },
    select: { turnId: true },
  });
  const indexed = new Set(existing.map((row) => row.turnId));
  const missing = scenes.filter(({ turn }) => !indexed.has(turn.id));
  for (let offset = 0; offset < missing.length; offset += 64) {
    const batch = missing.slice(offset, offset + 64);
    const texts = batch.map(({ turn }) => {
      const action = isContinuation ? continuationDirection(turn.action) : turn.action;
      return [action, notes.get(turn.id)!.sceneSummary].filter(Boolean).join('\n');
    });
    const rows = await embed(model, texts, requestId);
    const values = batch.map(
      ({ turn }, i) => Prisma.sql`(${turn.id}, ${model}, ${rows[i]}::vector)`,
    );
    await withSave(
      saveId,
      batch[0].turn.id,
      (tx) => tx.$executeRaw`
      INSERT INTO "StoryEmbedding" ("turnId", model, embedding)
      VALUES ${Prisma.join(values)} ON CONFLICT ("turnId",model) DO NOTHING`,
    );
  }
}

async function matches(past: Episode[], queryText: string, requestId: string) {
  const model = await embeddingModel();
  const ids = past.map((e) => e.turn.id);
  const available = await db.storyEmbedding.findFirst({
    where: { model, turnId: { in: ids } },
    select: { turnId: true },
  });
  if (!available) return new Set<string>();
  const [query] = await embed(model, [queryText], requestId);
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
  memory: Memory,
  episodes: Episode[],
  intent: { action: string } | { readerDirection: string | null },
  summary: string | undefined,
  requestId: string,
) {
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
      related = await matches(past, queryText, requestId);
    } catch (error) {
      // 索引暂时不可用时，精确事实、角色认知、上轮原文仍然有效。下一回合补齐索引。
      logException('fiction.recall', error, { requestId, turnId: last.id });
    }
  }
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
