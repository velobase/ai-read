import { z } from 'zod';
import type { Prisma, StoryTurn } from '@/prisma/generated/client';
import { FictionError, type FictionTurn } from './types';

const usage = z.object({ input: z.number(), output: z.number(), cache: z.number() });

export type Episode = {
  turn: FictionTurn;
  actionId: string;
  shortcut?: boolean;
  usage?: z.infer<typeof usage>;
  createdAt: string;
};

// 小说中的尝试、对白是剧情上下文。书内的写作方向只引导当次生成，不作为正文事实。
export function sceneContext(turn: FictionTurn, isContinuation: boolean) {
  const { number, content, action } = turn;
  return isContinuation ? { number, content } : { number, action, content };
}

export function sceneOf(row: StoryTurn): Episode {
  const { id, number, action, content, choices, ending, actionId, shortcut, createdAt } = row;
  return {
    turn: { id, number, action, content, choices, ending },
    actionId,
    shortcut,
    usage: row.usage === null ? undefined : usage.parse(row.usage),
    createdAt: createdAt.toISOString(),
  };
}

export const changed = () =>
  new FictionError(
    'story_changed',
    409,
    '存档已经更新，请重新打开。',
    'This save changed. Please reopen it.',
  );

export async function scenes(tx: Prisma.TransactionClient, saveId: string): Promise<Episode[]> {
  const rows = await tx.storyTurn.findMany({ where: { saveId }, orderBy: { number: 'asc' } });
  if (!rows.length || rows.some((row, i) => row.number !== i))
    throw new Error('该存档的剧情记录不完整。');
  return rows.map(sceneOf);
}
