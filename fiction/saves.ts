import { createHash, randomUUID } from 'node:crypto';
import { Prisma } from '@/prisma/generated/client';
import { database as db } from '@/prisma/database';
import type {
  ContinuationSource,
  FictionSave,
  FictionSession,
  FictionStory,
} from '@/api-client/fiction';
import { isPublicCover } from '@/api-client/public-assets';
import { definitionFor, languageOf, publishedStory, sourceFor, type SavedAnchor } from './stories';
import { changed, sceneOf, scenes, type Episode } from './scene';
import { FictionError, type FictionLanguage, type Owner } from './types';
import { publicAssetUrl } from '@/lib/server/public-assets';
import type { Platform } from '@/api-client/billing';
import { storyOpenEvents } from '@/lib/server/appsflyer-events';

const readerSave = { source: { not: Prisma.DbNull } } satisfies Prisma.StorySaveWhereInput;
const storySave = {
  source: { equals: Prisma.DbNull },
  revision: { story: { deletedAt: null } },
} satisfies Prisma.StorySaveWhereInput;

const include = {
  revision: { select: { storyId: true, language: true, definition: true } },
} as const;
export type Save = Prisma.StorySaveGetPayload<{ include: typeof include }>;

type NewSave = Owner & { id: string; revisionId: string; origin: string };

// 仅供已受理的后台任务按其关联的存档读取。API 入口必须调用 ownedSession。
export function loadSave(id: string): Promise<Save> {
  return db.storySave.findUniqueOrThrow({ where: { id }, include });
}

const withHead = {
  ...include,
  turns: { orderBy: { number: 'desc' }, take: 1 },
} as const;

const unavailable = () =>
  new FictionError('story_missing', 404, '未找到作品或存档。', 'Story or save not found.');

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

async function listSaves(
  owner: Owner,
  filter: Prisma.StorySaveWhereInput,
  language?: FictionLanguage,
) {
  const sessions = await db.storySave.findMany({
    where: { ...owner, AND: filter },
    include: {
      turns: withHead.turns,
      revision: {
        select: {
          ...include.revision.select,
          published: true,
          story: { select: { cover: true, published: true } },
        },
      },
    },
  });
  const saves = sessions.map((session) => {
    const item = save(session, sceneOf(session.turns[0]));
    const { revision } = session;
    if (
      language &&
      (!revision.story.published || !revision.published || item.language !== language)
    ) {
      item.story = storyCard(revision);
    }
    return item;
  });
  return saves.sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
}

export async function continuations(
  owner: Owner,
  bookId: string | undefined,
  canGenerate: boolean,
) {
  const saves = await listSaves(
    owner,
    bookId === undefined
      ? readerSave
      : {
          source: { path: ['anchor', 'bookId'], equals: bookId },
        },
  );
  return { saves, canGenerate };
}

function storyCard(entry: {
  storyId: string;
  definition: unknown;
  story: { cover: string; published: boolean };
}): FictionStory {
  const { title, genre, blurb } = publishedStory.parse(entry.definition);
  const url = entry.story.cover && publicAssetUrl(entry.story.cover);
  return {
    id: entry.storyId,
    title,
    genre,
    blurb,
    published: entry.story.published,
    cover: isPublicCover(url, 'fiction') ? url : undefined,
  };
}

export async function catalog(owner: Owner, language: FictionLanguage, canGenerate: boolean) {
  const [entries, saves] = await Promise.all([
    db.storyRevision.findMany({
      where: { language, published: true, story: { published: true, deletedAt: null } },
      select: {
        storyId: true,
        definition: true,
        story: { select: { cover: true, published: true } },
      },
      orderBy: [{ story: { sort: 'asc' } }, { storyId: 'asc' }],
    }),
    listSaves(owner, storySave, language),
  ]);
  return {
    stories: entries.map(storyCard),
    saves,
    canGenerate,
  };
}

async function createSave(
  identity: NewSave,
  name: string,
  source: SavedAnchor | undefined,
  initialize: (tx: Prisma.TransactionClient) => Promise<void>,
) {
  return db.$transaction(async (tx) => {
    if (identity.userId) {
      const users = await tx.$queryRaw<
        unknown[]
      >`SELECT id FROM "User" WHERE id = ${identity.userId} FOR KEY SHARE`;
      if (!users.length) throw unavailable();
    }
    // 请求号同时是存档 ID。存档和初始剧情同事务写入，重试只返回原有分支。
    await tx.$queryRaw`SELECT 1 AS locked FROM pg_advisory_xact_lock(hashtextextended(${identity.id}, 0))`;
    const existing = await tx.storySave.findUnique({ where: { id: identity.id }, include });
    if (existing) {
      if (
        existing.origin !== identity.origin ||
        existing.guestHash !== identity.guestHash ||
        existing.userId !== identity.userId
      )
        throw changed();
      return existing;
    }
    const created = await tx.storySave.create({ data: { ...identity, name, source }, include });
    await initialize(tx);
    return created;
  });
}

function originOf(parts: string[]) {
  return createHash('sha256').update(JSON.stringify(parts)).digest('hex');
}

function openSave(
  identity: NewSave,
  name: string,
  opening: string,
  choices: string[],
  source?: SavedAnchor,
) {
  return createSave(identity, name, source, async (tx) => {
    await tx.storyTurn.create({
      data: {
        saveId: identity.id,
        number: 0,
        id: randomUUID(),
        actionId: randomUUID(),
        content: opening,
        choices,
      },
    });
  });
}

export async function startStory(
  owner: Owner,
  storyId: string,
  language: FictionLanguage,
  requestId: string,
) {
  const revision = await db.storyRevision.findFirst({
    where: { storyId, language, published: true, story: { published: true, deletedAt: null } },
    select: { id: true, definition: true },
  });
  if (!revision) throw unavailable();
  const { opening, choices } = publishedStory.parse(revision.definition);
  return openSave(
    {
      id: requestId,
      ...owner,
      revisionId: revision.id,
      origin: originOf(['start', storyId, language]),
    },
    language === 'zh' ? '初读' : 'First reading',
    opening,
    choices,
  );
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
  return openSave(
    identity,
    source.chapterTitle || source.bookTitle || (language === 'zh' ? '续写' : 'Continuation'),
    excerpt,
    [],
    { anchor, rootId: requestId },
  );
}

export async function ownedSession(owner: Owner, id: string): Promise<Save> {
  const session = await db.storySave.findFirst({
    where: { id, ...owner, revision: { story: { deletedAt: null } } },
    include,
  });
  if (!session) throw unavailable();
  return session;
}

export function view(session: Save, episodes: Episode[]): FictionSession {
  return { save: save(session, episodes.at(-1)!), turns: episodes.map((e) => e.turn) };
}

export async function read(session: Save, opened?: { platform: Platform; started?: boolean }) {
  return db.$transaction(
    async (tx) => {
      const result = view(session, await scenes(tx, session.id));
      const input = await tx.storyAction.findFirst({
        where: { saveId: session.id, state: 'running', headId: result.save.headId },
        select: { actionId: true, headId: true, action: true },
      });
      if (input) {
        const { actionId, headId, action } = input;
        result.pending = { sessionId: session.id, actionId, headId, text: action };
      }
      if (opened && session.source === null)
        await storyOpenEvents(
          tx,
          session.userId || 'guest:' + session.guestHash,
          opened.platform,
          session.revision.storyId,
          session.id,
          opened.started ? session.createdAt : undefined,
        );
      return result;
    },
    { isolationLevel: 'RepeatableRead' },
  );
}

export async function fork(
  owner: Owner,
  session: Save,
  turnId: string,
  name: string,
  requestId: string,
) {
  const identity = {
    id: requestId,
    ...owner,
    revisionId: session.revisionId,
    origin: originOf(['fork', session.id, turnId, name]),
  };
  return createSave(identity, name, sourceFor(session), async (tx) => {
    const head = await tx.storyTurn.findUnique({
      where: { saveId_id: { saveId: session.id, id: turnId } },
      select: { number: true },
    });
    if (!head) throw unavailable();
    const copied = await tx.$executeRaw`
      INSERT INTO "StoryTurn" ("saveId", number, id, action, content, choices, ending,
                               "actionId", shortcut, usage, "createdAt")
      SELECT ${requestId}, number, id, action, content, choices, ending,
             "actionId", shortcut, usage, "createdAt"
      FROM "StoryTurn" WHERE "saveId" = ${session.id} AND number <= ${head.number}`;
    if (copied !== head.number + 1) throw changed();
  });
}

export async function rename(session: Save, name: string) {
  const updated = await db.storySave.update({
    where: { id: session.id },
    data: { name, updatedAt: new Date() },
    include: withHead,
  });
  return save(updated, sceneOf(updated.turns[0]));
}
