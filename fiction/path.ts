import { database as db } from '@/prisma/database';
import {
  stageCueSchema,
  worldStateSchema,
  type FictionTurn,
  type StageCue,
  type WorldState,
} from './types';

type RawPathRow = {
  id: string;
  treeId: string;
  parentId: string | null;
  number: number;
  actionId: string;
  action: string | null;
  shortcut: boolean;
  worldState: unknown;
  stageCue: unknown;
  content: string;
  choices: string[];
  ending: string | null;
  createdAt: Date;
  publicSummary: string | null;
};

export type PathNode = {
  id: string;
  treeId: string;
  parentId: string | null;
  number: number;
  actionId: string;
  action: string | null;
  shortcut: boolean;
  worldState: WorldState;
  stageCue: StageCue | null;
  content: string;
  choices: string[];
  ending: string | null;
  createdAt: string;
  publicSummary: string | null;
};

export function toPublicTurn(node: PathNode): FictionTurn {
  return {
    id: node.id,
    number: node.number,
    action: node.action,
    content: node.content,
    choices: node.choices,
    ending: node.ending,
  };
}

export async function loadPath(headTurnId: string): Promise<PathNode[]> {
  const rows = await db.$queryRaw<RawPathRow[]>`
    WITH RECURSIVE chain AS (
      SELECT t.id, t."treeId", t."parentId", t.number, t."actionId", t.action,
             t.shortcut, t."worldState", t."stageCue", t.content, t.choices,
             t.ending, t."createdAt", s."publicSummary"
      FROM "StoryTurn" t
      LEFT JOIN "StorySummary" s ON s."turnId" = t.id
      WHERE t.id = ${headTurnId}
      UNION ALL
      SELECT p.id, p."treeId", p."parentId", p.number, p."actionId", p.action,
             p.shortcut, p."worldState", p."stageCue", p.content, p.choices,
             p.ending, p."createdAt", s."publicSummary"
      FROM "StoryTurn" p
      JOIN chain c ON p.id = c."parentId"
      LEFT JOIN "StorySummary" s ON s."turnId" = p.id
    )
    SELECT * FROM chain ORDER BY number ASC
  `;

  if (!rows.length || rows.some((row, index) => row.number !== index)) {
    throw new Error(`Incomplete story turn path for headTurnId=${headTurnId}.`);
  }

  return rows.map((row) => ({
    id: row.id,
    treeId: row.treeId,
    parentId: row.parentId,
    number: row.number,
    actionId: row.actionId,
    action: row.action,
    shortcut: row.shortcut,
    worldState: worldStateSchema.parse(row.worldState),
    stageCue: row.stageCue ? stageCueSchema.parse(row.stageCue) : null,
    content: row.content,
    choices: row.choices,
    ending: row.ending,
    createdAt: row.createdAt.toISOString(),
    publicSummary: row.publicSummary,
  }));
}
