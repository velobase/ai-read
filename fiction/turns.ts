import 'server-only';
import { getRun, start } from 'workflow/api';
import { HookConflictError } from 'workflow/errors';
import { getWorld } from 'workflow/runtime';
import { storyTurn } from '@/workflows/story';
import { failTurn, type Frame, type TurnKey } from './generation';
import { database as db } from '@/prisma/database';
import { productionInstallationId, logException, traceParent } from '@/logger';
import { reserve } from '@/lib/server/billing/charging';
import { BillingError } from '@/lib/server/billing/config';
import { transact, type Tx } from '@/lib/server/billing/ledger';
import type { BillingVersion } from '@/lib/server/ai-provider';
import type { Platform } from '@/api-client/billing';
import { continuationDirection, type FictionMove, type FictionTurn } from '@/api-client/fiction';
import type { storyModels } from './provider';
import { changed, scenes, type Episode } from './scene';
import { read, type Save } from './saves';
import { FictionError } from './types';

function actionFor(head: FictionTurn, move: FictionMove) {
  const action = move.choice !== undefined ? head.choices[move.choice] : move.text.trim();
  if (!action)
    throw new FictionError(
      'invalid_action',
      400,
      '请选择一个选项或输入内容。',
      'Choose an option or type how to continue.',
    );
  return action;
}

function committed(episodes: Episode[], move: FictionMove) {
  const index = episodes.findIndex((e) => e.actionId === move.actionId);
  if (index < 0) return false;
  const parent = episodes[index - 1]?.turn;
  if (
    !parent ||
    parent.id !== move.headId ||
    episodes[index].turn.action !== actionFor(parent, move)
  )
    throw changed();
  return true;
}

export type Access = {
  canGenerate: boolean;
  platform: Platform;
  billing: BillingVersion;
  localPreview: boolean;
  guestIp: string;
};

const failed = () =>
  new FictionError(
    'turn_failed',
    502,
    '续写中断，原存档仍保留。请重试。',
    'Generation stopped. Your save is intact. Please retry.',
  );

// Database admission is durable before queue submission. A hook deduplicates dispatches
// when an instance dies between creating a run and persisting its id.
async function dispatch(key: TurnKey) {
  const { saveId, actionId } = key;
  return transact(async (tx) => {
    await tx.$queryRaw`SELECT id FROM "StorySave" WHERE id=${saveId} FOR UPDATE`;
    await tx.$queryRaw`SELECT "actionId" FROM "StoryAction" WHERE "saveId"=${saveId} AND "actionId"=${actionId} FOR UPDATE`;
    const where = { saveId_actionId: key };
    const existing = await tx.storyAction.findUnique({ where });
    if (!existing || existing.runId || existing.state !== 'running') return existing?.runId;
    let runId: string;
    try {
      runId = (
        await start(storyTurn, [key], { hook: { token: 'story:' + saveId + ':' + actionId } })
      ).runId;
    } catch (error) {
      if (!HookConflictError.is(error) || !error.conflictingRunId) throw error;
      runId = error.conflictingRunId;
    }
    await tx.storyAction.update({ where, data: { runId } });
    return runId;
  });
}

// A run cancelled or failed outside its workflow body can miss the finally step.
// Postgres readers wait for an explicit EOF, even after the run is terminal.
async function closeStream(runId: string) {
  const ops: Promise<unknown>[] = [];
  const stream = getRun(runId).getWritable<Frame>({ ops });
  await Promise.all([stream.close(), ...ops]).catch((error) =>
    logException('fiction.stream.close', error, { runId }),
  );
}

export async function resumePending() {
  const pending = await db.storyAction.findMany({
    where: { state: 'running' },
    select: { saveId: true, actionId: true, runId: true },
  });
  if (!pending.length) return;
  const ids = pending.flatMap(({ runId }) => (runId ? [runId] : []));
  // The Postgres World supports a single batch lookup for the active actions.
  const world = await getWorld();
  const runs = await world.runs.getMany!(ids, { resolveData: 'none' });
  const interrupted = new Set(
    runs.flatMap((run) =>
      run && (run.status === 'failed' || run.status === 'cancelled') ? [run.runId] : [],
    ),
  );
  for (const { runId, ...key } of pending) {
    try {
      if (!runId) await dispatch(key);
      else if (interrupted.has(runId)) {
        await failTurn(key, runId);
        await closeStream(runId);
      }
    } catch (error) {
      logException('fiction.dispatch', error, { ...key, runId });
    }
  }
}

export async function advance(
  access: Access,
  session: Save,
  move: FictionMove,
  models: Awaited<ReturnType<typeof storyModels>>,
) {
  const { canGenerate, platform, billing, localPreview, guestIp } = access;
  const { headId, actionId } = move;
  const saveId = session.id;
  const key = { saveId, actionId };
  const pending = await transact(async (tx) => {
    await tx.$queryRaw`SELECT id FROM "StorySave" WHERE id=${saveId} FOR UPDATE`;
    const episodes = await scenes(tx, saveId);
    if (committed(episodes, move)) return null;
    const head = episodes.at(-1)!.turn;
    if (head.id !== headId || head.ending) throw changed();
    const action = actionFor(head, move);
    const existing = await tx.storyAction.findUnique({ where: { saveId_actionId: key } });
    if (existing) {
      if (existing.headId !== headId || existing.action !== action) throw changed();
      if (existing.state !== 'running') throw failed();
      return existing;
    }
    if (!canGenerate)
      throw new FictionError(
        'login_required',
        403,
        '登录后即可续写。',
        'Sign in to continue this story.',
      );
    if (!models)
      throw new FictionError(
        'model_unavailable',
        503,
        '还未配置续写模型。',
        'Story generation is not configured.',
      );
    if (await tx.storyAction.findFirst({ where: { saveId, state: 'running' } }))
      throw new FictionError(
        'story_busy',
        409,
        '正在续写，请稍后重新打开。',
        'Writing is in progress. Reopen it in a moment.',
      );
    const shortcut =
      move.choice !== undefined ||
      (session.source !== null && continuationDirection(action) === null);
    let holdId: string | undefined;
    if (!localPreview) {
      try {
        const charge = await reserve(
          {
            user: session.userId || 'guest:' + session.guestHash,
            platform,
            billing,
            action: 'fiction.turn',
            key: 'turn:' + saveId + ':' + actionId,
            model: models.writer.model,
            guestIp,
            characters: Array.from(move.text ?? ' ').length,
          },
          tx,
        );
        holdId = charge?.detach();
      } catch (error) {
        // Commit the original first-purchase offer even when funds are insufficient.
        if (error instanceof BillingError && error.code === 'insufficient_credits') return error;
        throw error;
      }
    }
    return tx.storyAction.create({
      data: {
        ...key,
        headId,
        action,
        shortcut,
        holdId,
        platform,
        productionInstallationId:
          localPreview || session.source !== null ? null : productionInstallationId(platform),
        models: JSON.parse(JSON.stringify(models)),
        traceparent: traceParent(),
      },
    });
  });
  if (pending instanceof BillingError) throw pending;
  const runId = pending && (pending.runId ?? (await dispatch(key)));
  return async (onText: (text: string) => void, signal: AbortSignal) => {
    if (runId) {
      const run = getRun(runId);
      const reader = run.getReadable<Frame>().getReader();
      const stop = () =>
        void reader.cancel().catch((error) => logException('fiction.stream.cancel', error, key));
      signal.addEventListener('abort', stop, { once: true });
      // The run can also fail after its hold was settled, before writing EOF.
      let reading = true;
      void run.returnValue.catch((error) => {
        if (!reading) return;
        logException('fiction.stream.run', error, { ...key, runId });
        stop();
      });
      let text = '';
      try {
        if (signal.aborted) stop();
        while (!signal.aborted) {
          const { value, done } = await reader.read();
          if (done) break;
          text = 'reset' in value ? value.reset : text + value.delta;
          onText(text);
        }
      } finally {
        reading = false;
        signal.removeEventListener('abort', stop);
        reader.releaseLock();
      }
      if (
        !signal.aborted &&
        !(await db.storyTurn.findUnique({ where: { saveId_actionId: key }, select: { id: true } }))
      )
        throw failed();
    }
    return read(session);
  };
}

export async function eraseStoryRuns(tx: Tx, userId: string) {
  const runs = await tx.storyAction.findMany({
    where: { save: { userId }, runId: { not: null } },
    select: { runId: true },
  });
  for (const { runId } of runs) {
    if (!runId) continue;
    const run = getRun(runId);
    let result = await run.delete();
    if (result.outcome === 'skipped') {
      await run.cancel();
      await closeStream(runId);
      result = await run.delete();
    }
    if (result.outcome === 'failed' || result.outcome === 'skipped')
      throw new Error('Failed to erase story run.', { cause: result });
  }
}
