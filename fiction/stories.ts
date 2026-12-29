import { z } from 'zod';
import { database as db } from '@/prisma/database';
import type { Context } from '@earendil-works/chord/context';
import type { DocumentReader } from '@earendil-works/pi-durable';
import { verifySave } from './binding';

export const languageOf = z.enum(['zh', 'en']);
export const definitionOf = z.object({
  title: z.string(),
  genre: z.string(),
  blurb: z.string(),
  premise: z.string(),
  characters: z.string(),
  direction: z.string(),
  opening: z.string(),
  choices: z.array(z.string()).nonempty(),
});

// 续写始终读开局选定的版本，即使目录已经切换到新版本。
export async function storyFor(runtime: DocumentReader, conversationId: bigint, context: Context) {
  const save = await db.storySave.findUniqueOrThrow({
    where: { conversationId },
    include: { revision: { select: { definition: true, language: true } } },
  });
  await verifySave(runtime, save, context);
  const { revision } = save;
  return {
    definition: definitionOf.parse(revision.definition),
    language: languageOf.parse(revision.language),
  };
}
