import { BACKGROUND_CONTEXT as context } from '@earendil-works/chord/context';
import { Creation, verifySave, type NewSave } from './binding';
import { createHash, randomUUID } from 'node:crypto';
import type { Prisma } from '@/prisma/generated/client';
import { database as db } from '@/prisma/database';
import type { FictionSave, FictionSession } from '@/api-client/fiction';
import { conversationOf, durable, createStory, forkStory, headOf, history } from './pi/harness';
import { definitionOf, languageOf } from './stories';
import { scheduleMemory } from './agents/memory';
import { changed, pendingAction, scenes, type Episode } from './scene';
import { FictionError, type FictionLanguage, type Owner } from './types';

import { publicAssetUrl } from '@/lib/server/public-assets';
import covers from './covers.json';

const coverKeys = new Map(Object.entries(covers));

const include = { revision: { select: { storyId: true, language: true } } } as const;
export type Save = Prisma.StorySaveGetPayload<{ include: typeof include }>;

const unavailable = () =>
  new FictionError('story_missing', 404, '未找到作品或存档。', 'Story or save not found.');

function save(session: Save, episode: Episode): FictionSave {
  const head = episode.turn;
  return {
    id: session.id,
    storyId: session.revision.storyId,
    language: languageOf.parse(session.revision.language),
    name: session.name,
    headId: head.id,
    number: head.number,
    ended: !!head.ending,
    updatedAt: new Date(
      Math.max(session.updatedAt.getTime(), Date.parse(episode.createdAt)),
    ).toISOString(),
    preview: head.ending || head.action || head.content.split('\n')[0]!,
  };
}

export async function catalog(owner: Owner, language: FictionLanguage, canGenerate: boolean) {
  const [entries, sessions] = await Promise.all([
    db.storyRevision.findMany({
      where: { language, published: true, story: { published: true } },
      select: { storyId: true, definition: true, story: { select: { cover: true } } },
      orderBy: { story: { sort: 'asc' } },
    }),
    db.storySave.findMany({
      where: { ...owner, revision: { story: { published: true } } },
      include,
    }),
  ]);
  const saves = await Promise.all(
    sessions.map(async (session) => save(session, await headOf(session))),
  );
  return {
    stories: entries.map((entry) => {
      const { title, genre, blurb } = definitionOf.parse(entry.definition);
      const key = coverKeys.get(entry.story.cover);
      return {
        id: entry.storyId,
        cover: key ? publicAssetUrl(key) : undefined,
        title,
        genre,
        blurb,
      };
    }),
    saves: saves.sort((a, b) => b.updatedAt.localeCompare(a.updatedAt)),
    canGenerate,
  };
}

async function createSave(identity: NewSave, name: string, create: () => Promise<bigint>) {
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
    return tx.storySave.create({ data: { ...save, name, conversationId }, include });
  });
}

function originOf(parts: string[]) {
  return createHash('sha256').update(JSON.stringify(parts)).digest('hex');
}

export async function start(
  owner: Owner,
  storyId: string,
  language: FictionLanguage,
  requestId: string,
): Promise<Save> {
  const revision = await db.storyRevision.findFirst({
    where: { storyId, language, published: true, story: { published: true } },
    select: { id: true, definition: true },
  });
  if (!revision) throw unavailable();
  const definition = definitionOf.parse(revision.definition);
  const identity = {
    id: requestId,
    ...owner,
    revisionId: revision.id,
    origin: originOf(['start', storyId, language]),
  };
  return createSave(identity, language === 'zh' ? '初读' : 'First reading', () =>
    createStory(
      identity,
      {
        id: randomUUID(),
        number: 0,
        content: definition.opening,
        choices: definition.choices,
        action: null,
        ending: null,
      },
      randomUUID(),
    ),
  );
}

export async function ownedSession(owner: Owner, id: string): Promise<Save> {
  const session = await db.storySave.findFirst({
    where: { id, ...owner, revision: { story: { published: true } } },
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
  return createSave(identity, name, () => forkStory(session, head.entryId, identity));
}

export async function rename(session: Save, name: string) {
  const updated = await db.storySave.update({
    where: { id: session.id },
    data: { name, updatedAt: new Date() },
    include,
  });
  return save(updated, await headOf(updated));
}
