import { z } from 'zod';
import { database as db } from '@/prisma/database';
import type { Prisma } from '@/prisma/generated/client';
import type { Episode } from '../scene';
import { identity, updateProfile, type Profile } from './characters';

const field = z.string().trim().min(1);
const memoryChange = z.object({
  kind: z.enum(['fact', 'knowledge', 'thread', 'relationship']),
  subject: field,
  key: field,
  value: field,
});

export const noteSchema = z.object({
  sceneSummary: field,
  changes: z.array(memoryChange),
  protagonist: identity,
  pace: z.enum(['quiet', 'progress', 'conflict', 'respite']),
});
export type Note = z.infer<typeof noteSchema>;
export type Memory = {
  through: number;
  records: (z.infer<typeof memoryChange> & { turn: number })[];
  protagonist: Profile;
};

// 分支只共享切点内的正式回合。遇到尚未补记的回合即停，后续原文由作者直接读取。
export async function readMemory(episodes: Episode[]) {
  const rows = await db.storyMemory.findMany({
    where: { turnId: { in: episodes.slice(1).map(({ turn }) => turn.id) } },
  });
  const notes = new Map(rows.map(({ turnId, note }) => [turnId, noteSchema.parse(note)]));
  const memory: Memory = { through: 0, records: [], protagonist: {} };
  const positions = new Map<string, number>();
  function append({ turn }: Episode, note: Note) {
    if (turn.number !== memory.through + 1) throw new Error('剧情存档和记忆所在回合不一致。');
    notes.set(turn.id, note);
    memory.protagonist = updateProfile(memory.protagonist, note.protagonist);
    for (const change of note.changes) {
      const key = JSON.stringify([change.kind, change.subject, change.key]);
      const index = positions.get(key) ?? memory.records.length;
      if (memory.records[index]?.value === change.value) continue;
      positions.set(key, index);
      memory.records[index] = { ...change, turn: turn.number };
    }
    memory.through = turn.number;
  }
  for (const scene of episodes.slice(1)) {
    const note = notes.get(scene.turn.id);
    if (!note) break;
    append(scene, note);
  }
  return { notes, memory, append };
}

// 共享增量与索引以回合为键，不依赖单个存档的级联删除。短事务内与账号注销互斥。
export async function withSave<T>(
  saveId: string,
  turnId: string,
  write: (tx: Prisma.TransactionClient) => Promise<T>,
) {
  return db.$transaction(async (tx) => {
    const rows = await tx.$queryRaw<{ id: string }[]>`
      SELECT s.id FROM "StorySave" s JOIN "StoryTurn" t ON s.id = t."saveId"
      WHERE s.id = ${saveId} AND t.id = ${turnId} FOR KEY SHARE OF s`;
    if (!rows.length) throw new Error('剧情存档已删除。');
    return write(tx);
  });
}

export function storeNote(saveId: string, turnId: string, note: Note) {
  return withSave(saveId, turnId, async (tx) => {
    // 同时补记共享前缀时，所有分支从最先提交的增量继续，不能各自采纳不同结果。
    await tx.storyMemory.createMany({ data: [{ turnId, note }], skipDuplicates: true });
    const row = await tx.storyMemory.findUniqueOrThrow({ where: { turnId } });
    return noteSchema.parse(row.note);
  });
}
