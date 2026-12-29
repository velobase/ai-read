import { logException } from '@/logger';
import { database as db } from '@/prisma/database';
import { generateStructured } from './llm';
import type { PathNode } from './path';
import { summaryMessages, summaryOutputSchema, summaryPrompt } from './prompts';
import type { FictionLanguage, PublicStory } from './types';

const inFlight = new Set<string>();

export function maybeWarmPublicSummary(
  treeId: string,
  language: FictionLanguage,
  pub: PublicStory,
  path: PathNode[],
): void {
  const head = path.at(-1);
  if (!head || head.ending || head.number < 15) return;

  const targetNumber = Math.floor((head.number - 5) / 10) * 10;
  if (targetNumber < 10) return;

  const targetNode = path[targetNumber];
  if (!targetNode || targetNode.publicSummary || inFlight.has(targetNode.id)) return;

  let priorNumber = 0;
  let priorSummary: string | null = null;
  for (let n = targetNumber - 10; n >= 10; n -= 10) {
    if (path[n]?.publicSummary) {
      priorNumber = n;
      priorSummary = path[n].publicSummary;
      break;
    }
  }

  const slice = path.slice(priorNumber + 1, targetNumber + 1);
  if (!slice.length) return;

  inFlight.add(targetNode.id);
  void (async () => {
    try {
      const existing = await db.storySummary.findUnique({
        where: { turnId: targetNode.id },
        select: { turnId: true },
      });
      if (existing) return;

      const { data } = await generateStructured({
        role: 'summarizer',
        system: summaryPrompt(language, pub),
        messages: summaryMessages(priorSummary, slice),
        schema: summaryOutputSchema,
        schemaName: 'fiction_public_summary',
        requestId: targetNode.id,
        signal: AbortSignal.timeout(45_000),
      });

      await db.storySummary.upsert({
        where: { turnId: targetNode.id },
        update: {},
        create: {
          turnId: targetNode.id,
          treeId,
          throughNumber: targetNode.number,
          publicSummary: data.publicSummary.trim(),
        },
      });
    } catch (error) {
      logException('fiction.summarizer', error, {
        treeId,
        turnId: targetNode.id,
        throughNumber: targetNode.number,
      });
    } finally {
      inFlight.delete(targetNode.id);
    }
  })();
}
