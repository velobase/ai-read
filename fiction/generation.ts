import 'server-only';
import { randomUUID } from 'node:crypto';
import { Output, streamText } from 'ai';
import { database as db } from '@/prisma/database';
import { logException, observe, withTraceParent } from '@/logger';
import { modelOptions, trackRequest, usageFor } from '@/lib/server/ai-provider';
import { resumeCharge } from '@/lib/server/billing/charging';
import { transact } from '@/lib/server/billing/ledger';
import { storyActivationEvent } from '@/lib/server/appsflyer-events';
import { recordMemory } from './agents/memory';
import { writerPrompt } from './agents/writer';
import { turnSchema, parseTurn } from './output';
import { modelsSchema } from './provider';
import { loadSave } from './saves';
import { changed, scenes } from './scene';
import { sourceFor } from './stories';

export type Frame = { delta: string } | { reset: string };
export type TurnKey = { saveId: string; actionId: string };

export async function generateTurn(
  key: TurnKey,
  runId: string,
  emit: (frame: Frame) => Promise<void>,
) {
  const { saveId, actionId } = key;
  const where = { saveId_actionId: key };
  // Wait for the dispatch transaction before reading the assigned run.
  await db.storyAction.updateMany({
    where: { ...key, state: 'running', runId: null },
    data: { runId },
  });
  const move = await db.storyAction.findUniqueOrThrow({ where });
  if (move.runId !== runId || move.state !== 'running')
    return move.runId === runId && move.state === 'done';
  return withTraceParent(move.traceparent, () =>
    observe('fiction.turn', async () => {
      const charge = move.holdId ? await resumeCharge(move.holdId) : undefined;
      try {
        if (move.holdId && !charge) throw new Error('Missing reservation for story turn.');
        const [save, episodes] = await Promise.all([loadSave(saveId), scenes(db, saveId)]);
        const head = episodes.at(-1)!.turn;
        if (head.id !== move.headId) throw changed();
        const { writer } = modelsSchema.parse(move.models);
        const prompt = await writerPrompt(save, episodes, move);
        const { value: turn, usage } = await trackRequest(
          writer,
          'fiction.writer',
          actionId,
          async (id) => {
            const stream = streamText({
              ...modelOptions(writer, 'fiction.writer', id, turnSchema),
              ...prompt,
              output: Output.object({ schema: turnSchema }),
              onError: ({ error }) =>
                logException('fiction.stream', error, { saveId, actionId, runId, id }),
            });
            let sent = '';
            await emit({ reset: '' });
            for await (const part of stream.partialOutputStream) {
              const text = part.body;
              if (text === undefined || text === sent) continue;
              await emit(
                text.startsWith(sent) ? { delta: text.slice(sent.length) } : { reset: text },
              );
              sent = text;
            }
            const value = parseTurn(await stream.output);
            if ((await stream.finishReason) !== 'stop')
              throw new Error('Incomplete story turn.', { cause: await stream.response });
            return { value, usage: usageFor(await stream.totalUsage) };
          },
        );
        const storyId = sourceFor(save)?.rootId ?? save.revision.storyId;
        await transact(async (tx) => {
          await tx.$queryRaw`SELECT id FROM "StorySave" WHERE id=${saveId} FOR UPDATE`;
          const done = await tx.storyAction.updateMany({
            where: { ...key, runId, state: 'running' },
            data: { state: 'done' },
          });
          if (!done.count) return;
          const current = await tx.storyTurn.findFirstOrThrow({
            where: { saveId },
            orderBy: { number: 'desc' },
            select: { id: true },
          });
          if (current.id !== move.headId) throw changed();
          await tx.storyTurn.create({
            data: {
              saveId,
              actionId,
              id: randomUUID(),
              number: head.number + 1,
              action: move.action,
              shortcut: move.shortcut,
              usage,
              ...turn,
            },
          });
          await tx.storySave.update({ where: { id: saveId }, data: { updatedAt: new Date() } });
          await charge?.finish(
            true,
            usage,
            turn.ending ? storyId + ':' + turn.ending : undefined,
            tx,
          );
          if (save.userId)
            await tx.$executeRaw`INSERT INTO outreach_event(id,user_id,kind,target_id)
          SELECT concat(${saveId}::text,':',${actionId}::text,':',k),${save.userId},k,${saveId}
          FROM unnest(${turn.ending ? ['story_ready', 'ending'] : ['story_ready']}::text[]) k
          ON CONFLICT DO NOTHING`;
          if (move.productionInstallationId && save.source === null)
            await storyActivationEvent(
              tx,
              save.userId || 'guest:' + save.guestHash,
              move.platform,
              storyId,
              move.productionInstallationId,
            );
        });
        return true;
      } catch (error) {
        logException('fiction.turn', error, { saveId, actionId, runId });
        throw error;
      } finally {
        charge?.detach();
      }
    }),
  );
}

export async function failTurn(key: TurnKey, runId: string) {
  const move = await db.storyAction.findUnique({ where: { saveId_actionId: key } });
  if (move?.runId !== runId || move.state !== 'running') return;
  const charge = move.holdId ? await resumeCharge(move.holdId) : undefined;
  try {
    await transact(async (tx) => {
      const failed = await tx.storyAction.updateMany({
        where: { ...key, state: 'running', runId },
        data: { state: 'failed' },
      });
      if (failed.count) await charge?.finish(false, undefined, undefined, tx);
    });
  } finally {
    charge?.detach();
  }
}

export async function rememberTurn(key: TurnKey, runId: string) {
  const move = await db.storyAction.findFirst({
    where: { ...key, runId, state: 'done' },
    select: { traceparent: true },
  });
  if (move)
    await withTraceParent(move.traceparent, () =>
      observe('fiction.memory', () => recordMemory(key.saveId, key.actionId)),
    );
}
