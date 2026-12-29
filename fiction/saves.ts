import { BACKGROUND_CONTEXT as context } from '@earendil-works/chord/context';
import { Creation, verifySave, type NewSave } from './binding';
import { createHash, randomUUID } from 'node:crypto';
import type { Prisma } from '@/prisma/generated/client';
import { database as db } from '@/prisma/database';
import type { ContinuationSource, FictionSave, FictionSession } from '@/api-client/fiction';
import { conversationOf, durable, createStory, forkStory, headOf, history } from './pi/harness';
import { definitionFor, languageOf, sourceFor, type SavedAnchor } from './stories';
import { scheduleMemory } from './agents/memory';
import { changed, pendingAction, scenes, type Episode } from './scene';
import { FictionError, type FictionLanguage, type Owner } from './types';

const include = {
  revision: { select: { storyId: true, language: true, definition: true } },
} as const;
export type Save = Prisma.StorySaveGetPayload<{ include: typeof include }>;

const unavailable = () =>
  new FictionError('story_missing', 404, '未找到续写存档。', 'Continuation not found.');

function save(session: Save, episode: Episode): FictionSave {
  const head = episode.turn;
  const source = sourceFor(session);
  const title = source?.anchor.bookTitle ?? definitionFor(session).title;
  return {
    id: session.id,
    storyId: source?.rootId ?? session.revision.storyId,
    title,
    source: source?.anchor,
    language: languageOf.parse(session.revision.language),
    name: session.name,
    headId: head.id,
    number: head.number,
    ended: !!head.ending,
    updatedAt: new Date(
      Math.max(session.updatedAt.getTime(), Date.parse(episode.createdAt)),
    ).toISOString(),
    preview:
      head.ending ||
      (source && !head.number ? source.anchor.chapterTitle || title : head.content.split('\n')[0]!),
  };
}

export async function continuations(
  owner: Owner,
  bookId: string | undefined,
  canGenerate: boolean,
) {
  const sessions = await db.storySave.findMany({
    where: {
      ...owner,
      ...(bookId === undefined ? {} : { source: { path: ['anchor', 'bookId'], equals: bookId } }),
    },
    include,
  });
  const saves = await Promise.all(
    sessions.map(async (session) => save(session, await headOf(session))),
  );
  return { saves: saves.sort((a, b) => b.updatedAt.localeCompare(a.updatedAt)), canGenerate };
}

async function createSave(
  identity: NewSave,
  name: string,
  source: SavedAnchor | undefined,
  create: () => Promise<bigint>,
) {
  const harness = await durable();
  const { origin, ...save } = identity;
  return db.$transaction(async (tx) => {
    // 与注销互斥，避免注销结束后才新建此账号的 Pi 数据。
    if (save.userId) {
      const users = await tx.$queryRaw<
        unknown[]
      >`SELECT id FROM "User" WHERE id = ${save.userId} FOR KEY SHARE`;
      if (!users.length) throw unavailable();
    }
    await tx.$queryRaw`SELECT 1 AS locked FROM pg_advisory_xact_lock(hashtextextended(${save.id}, 0))`;
    const receipt = await harness.snapshot(Creation, save.id, context);
    if (receipt && receipt.origin !== origin) throw changed();
    const existing = await tx.storySave.findUnique({ where: { id: save.id }, include });
    if (existing) {
      if (
        !receipt ||
        existing.conversationId !== BigInt(receipt.conversationId) ||
        existing.revisionId !== receipt.revisionId ||
        existing.guestHash !== save.guestHash ||
        existing.userId !== save.userId
      )
        throw changed();
      return existing;
    }
    const conversationId = receipt ? BigInt(receipt.conversationId) : await create();
    if (receipt) {
      save.revisionId = receipt.revisionId;
      await verifySave(harness, { ...save, conversationId }, context);
    }
    return tx.storySave.create({ data: { ...save, name, source, conversationId }, include });
  });
}

function originOf(parts: string[]) {
  return createHash('sha256').update(JSON.stringify(parts)).digest('hex');
}

export async function start(
  owner: Owner,
  source: ContinuationSource,
  language: FictionLanguage,
  requestId: string,
): Promise<Save> {
  const { excerpt, ...anchor } = source;
  const identity = {
    id: requestId,
    ...owner,
    revisionId: 'reader-continuation-' + language,
    origin: originOf([
      'continue',
      language,
      source.bookId,
      source.bookTitle,
      source.chapterId,
      source.chapterTitle,
      source.paragraphId,
      excerpt,
    ]),
  };
  return createSave(
    identity,
    source.chapterTitle || source.bookTitle || (language === 'zh' ? '续写' : 'Continuation'),
    { anchor, rootId: requestId },
    () =>
      createStory(
        identity,
        {
          id: randomUUID(),
          number: 0,
          content: excerpt,
          choices: [],
          action: null,
          ending: null,
        },
        randomUUID(),
      ),
  );
}

export async function ownedSession(owner: Owner, id: string): Promise<Save> {
  const session = await db.storySave.findFirst({
    where: { id, ...owner },
    include,
  });
  if (!session) throw unavailable();
  return session;
}

// conversationId 只来自已经校验归属的存档，客户端只持有公开 UUID。
export function view(session: Save, episodes: Episode[]): FictionSession {
  return { save: save(session, episodes.at(-1)!), turns: episodes.map((e) => e.turn) };
}

export async function read(session: Save, canGenerate: boolean) {
  const conversation = await conversationOf(session);
  return conversation.commit(async (tx) => {
    const result = view(session, await scenes(tx, conversation.id));
    // 在同一快照中读取进度和行动。剧情已提交但 Pi 还在结算时，不再挂接旧行动。
    const input = await pendingAction(tx, conversation.id);
    // 此时 StorySave 和 Pi 绑定都已持久化，分叉切点缺少的记忆可以安全地异步补齐。
    if (canGenerate) await scheduleMemory(tx, conversation.id, result.save.number);
    if (input?.headId === result.save.headId) {
      const { actionId, headId, action } = input;
      result.pending = { sessionId: session.id, actionId, headId, text: action };
    }
    return result;
  }, context);
}

export async function fork(
  owner: Owner,
  session: Save,
  turnId: string,
  name: string,
  requestId: string,
) {
  const episodes = await history(session);
  const head = episodes.find(({ turn }) => turn.id === turnId);
  if (!head) throw unavailable();
  const identity = {
    id: requestId,
    ...owner,
    revisionId: session.revisionId,
    origin: originOf(['fork', session.id, turnId, name]),
  };
  return createSave(identity, name, sourceFor(session), () =>
    forkStory(session, head.entryId, identity),
  );
}

export async function rename(session: Save, name: string) {
  const updated = await db.storySave.update({
    where: { id: session.id },
    data: { name, updatedAt: new Date() },
    include,
  });
  return save(updated, await headOf(updated));
}
