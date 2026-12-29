import { z } from 'zod';
import { database as db } from '@/prisma/database';
import type { Context } from '@earendil-works/chord/context';
import type { DocumentReader } from '@earendil-works/pi-durable';
import type { ContinuationSource } from '@/api-client/fiction';
import { verifySave } from './binding';

export const languageOf = z.enum(['zh', 'en']);
const anchor = z.strictObject({
  bookId: z.string().min(1),
  bookTitle: z.string(),
  chapterId: z.string().min(1),
  chapterTitle: z.string(),
  paragraphId: z.string().min(1),
});
export const sourceOf = anchor.extend({
  excerpt: z.string().trim().min(1),
}) satisfies z.ZodType<ContinuationSource>;
const savedAnchor = z.strictObject({ rootId: z.uuid(), anchor });
export type SavedAnchor = z.infer<typeof savedAnchor>;

const definitionOf = z.object({
  title: z.string(),
  premise: z.string(),
  characters: z.string(),
  direction: z.string(),
});

export const publishedStory = definitionOf.extend({
  genre: z.string(),
  blurb: z.string(),
  opening: z.string(),
  choices: z.array(z.string()).nonempty(),
});

// Both modes share the save and branch machinery. Only the reader mode owns an excerpt.
export function sourceFor(save: { source: unknown; revisionId: string }) {
  if (!save.revisionId.startsWith('reader-continuation-')) return undefined;
  return savedAnchor.parse(save.source);
}

export function definitionFor(save: {
  source: unknown;
  revisionId: string;
  revision: { definition: unknown };
}) {
  const source = sourceFor(save)?.anchor;
  if (!source) return definitionOf.parse(save.revision.definition);
  return {
    title: source.bookTitle,
    premise: source.chapterTitle,
    characters: '',
    direction: '',
  };
}

export async function storyFor(runtime: DocumentReader, conversationId: bigint, context: Context) {
  const save = await db.storySave.findUniqueOrThrow({
    where: { conversationId },
    include: { revision: { select: { definition: true, language: true } } },
  });
  await verifySave(runtime, save, context);
  return {
    isContinuation: save.source !== null,
    definition: definitionFor(save),
    language: languageOf.parse(save.revision.language),
  };
}
