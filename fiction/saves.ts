import { randomUUID } from 'node:crypto';
import type { Prisma } from '@/prisma/generated/client';
import type { FictionCatalog, FictionSave, FictionSession } from '@/api-client/fiction';
import { database as db } from '@/prisma/database';
import { loadPath, toPublicTurn, type PathNode } from './path';
import {
  changed,
  initialWorldState,
  languageSchema,
  previewOf,
  storyScriptSchema,
  unavailable,
  type FictionLanguage,
  type Owner,
} from './types';

export const saveInclude = {
  tree: {
    select: {
      id: true,
      revisionId: true,
      revision: {
        select: {
          storyId: true,
          language: true,
          script: true,
        },
      },
    },
  },
} as const;

export type SaveRecord = Prisma.StorySaveGetPayload<{ include: typeof saveInclude }>;

export function toFictionSave(record: SaveRecord): FictionSave {
  return {
    id: record.id,
    storyId: record.tree.revision.storyId,
    language: languageSchema.parse(record.tree.revision.language),
    name: record.name,
    headId: record.headTurnId,
    number: record.turnCount,
    ended: record.ended,
    updatedAt: record.updatedAt.toISOString(),
    preview: record.preview,
  };
}

export function viewSession(record: SaveRecord, path: PathNode[]): FictionSession {
  const head = path.at(-1)!;
  const save: FictionSave = {
    ...toFictionSave(record),
    headId: head.id,
    number: head.number,
    ended: Boolean(head.ending),
    updatedAt: new Date(
      Math.max(record.updatedAt.getTime(), Date.parse(head.createdAt)),
    ).toISOString(),
    preview: previewOf(head),
  };

  const session: FictionSession = {
    save,
    turns: path.map(toPublicTurn),
  };

  const leaseActive = Boolean(record.leaseUntil && record.leaseUntil.getTime() > Date.now());
  if (
    leaseActive &&
    record.activeHeadId === save.headId &&
    record.activeActionId &&
    record.activeAction
  ) {
    session.pending = {
      sessionId: record.id,
      actionId: record.activeActionId,
      headId: record.activeHeadId,
      text: record.activeAction,
    };
  }

  return session;
}

export async function catalog(
  owner: Owner,
  language: FictionLanguage,
  canGenerate: boolean,
): Promise<FictionCatalog> {
  const [revisions, saves] = await Promise.all([
    db.storyRevision.findMany({
      where: { language, published: true, story: { published: true } },
      select: { storyId: true, script: true, story: { select: { cover: true } } },
      orderBy: { story: { sort: 'asc' } },
    }),
    db.storySave.findMany({
      where: { ...owner, tree: { revision: { story: { published: true } } } },
      include: saveInclude,
      orderBy: { updatedAt: 'desc' },
    }),
  ]);

  return {
    stories: revisions.map((entry) => {
      const { catalog: meta } = storyScriptSchema.parse(entry.script);
      return {
        id: entry.storyId,
        cover: entry.story.cover,
        title: meta.title,
        genre: meta.genre,
        blurb: meta.blurb,
      };
    }),
    saves: saves.map(toFictionSave),
    canGenerate,
  };
}

async function guardOwnerInTx(tx: Prisma.TransactionClient, owner: Owner, lockKey: string) {
  if (owner.userId) {
    const users = await tx.$queryRaw<{ id: string }[]>`
      SELECT id FROM "User" WHERE id = ${owner.userId} FOR KEY SHARE
    `;
    if (!users.length) throw unavailable();
  }
  await tx.$queryRaw`
    SELECT 1 AS locked FROM pg_advisory_xact_lock(hashtextextended(${lockKey}, 0))
  `;
}

export async function start(
  owner: Owner,
  storyId: string,
  language: FictionLanguage,
  requestId: string,
): Promise<SaveRecord> {
  const revision = await db.storyRevision.findFirst({
    where: { storyId, language, published: true, story: { published: true } },
    select: { id: true, script: true },
  });
  if (!revision) throw unavailable();

  const script = storyScriptSchema.parse(revision.script);
  const defaultName = language === 'zh' ? '初读' : 'First reading';

  return db.$transaction(async (tx) => {
    await guardOwnerInTx(tx, owner, requestId);

    const existing = await tx.storySave.findUnique({
      where: { id: requestId },
      include: saveInclude,
    });
    if (existing) {
      if (
        existing.userId !== owner.userId ||
        existing.guestHash !== owner.guestHash ||
        existing.tree.revisionId !== revision.id
      ) {
        throw changed();
      }
      return existing;
    }

    const tree = await tx.storyTree.create({
      data: {
        ...owner,
        revisionId: revision.id,
      },
    });

    const turn0 = await tx.storyTurn.create({
      data: {
        id: randomUUID(),
        treeId: tree.id,
        parentId: null,
        number: 0,
        actionId: randomUUID(),
        action: null,
        shortcut: false,
        worldState: initialWorldState(script, language),
        stageCue: undefined,
        content: script.public.opening,
        choices: [...script.public.choices],
        ending: null,
      },
    });

    return tx.storySave.create({
      data: {
        id: requestId,
        ...owner,
        treeId: tree.id,
        name: defaultName,
        headTurnId: turn0.id,
        turnCount: 0,
        ended: false,
        preview: previewOf(turn0),
      },
      include: saveInclude,
    });
  });
}

export async function ownedSession(owner: Owner, id: string): Promise<SaveRecord> {
  const record = await db.storySave.findFirst({
    where: {
      id,
      ...owner,
      tree: { revision: { story: { published: true } } },
    },
    include: saveInclude,
  });
  if (!record) throw unavailable();
  return record;
}

export async function read(record: SaveRecord): Promise<FictionSession> {
  const fresh = await db.storySave.findUnique({
    where: { id: record.id },
    include: saveInclude,
  });
  if (!fresh) throw unavailable();
  const path = await loadPath(fresh.headTurnId);
  return viewSession(fresh, path);
}

export async function fork(
  owner: Owner,
  source: SaveRecord,
  turnId: string,
  name: string,
  requestId: string,
): Promise<SaveRecord> {
  const path = await loadPath(source.headTurnId);
  const target = path.find((node) => node.id === turnId);
  if (!target) throw unavailable();

  return db.$transaction(async (tx) => {
    await guardOwnerInTx(tx, owner, requestId);

    const existing = await tx.storySave.findUnique({
      where: { id: requestId },
      include: saveInclude,
    });
    if (existing) {
      if (
        existing.userId !== owner.userId ||
        existing.guestHash !== owner.guestHash ||
        existing.treeId !== source.treeId ||
        existing.headTurnId !== target.id ||
        existing.name !== name
      ) {
        throw changed();
      }
      return existing;
    }

    return tx.storySave.create({
      data: {
        id: requestId,
        ...owner,
        treeId: source.treeId,
        name,
        headTurnId: target.id,
        turnCount: target.number,
        ended: Boolean(target.ending),
        preview: previewOf(target),
      },
      include: saveInclude,
    });
  });
}

export async function rename(record: SaveRecord, name: string): Promise<FictionSave> {
  const updated = await db.storySave.update({
    where: { id: record.id },
    data: { name, updatedAt: new Date() },
    include: saveInclude,
  });
  return toFictionSave(updated);
}
