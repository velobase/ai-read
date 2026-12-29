import { randomUUID } from 'node:crypto';
import type { FictionMove, FictionSession } from '@/api-client/fiction';
import { logException } from '@/logger';
import { database as db } from '@/prisma/database';
import { generateStructured, isStoryModelAvailable, streamProse } from './llm';
import { loadPath, type PathNode } from './path';
import {
  agencyMessages,
  agencyOutputSchema,
  agencyPrompt,
  directorMessages,
  directorOutputSchema,
  directorPrompt,
  fallbackChoices,
  narratorMessages,
  narratorPrompt,
} from './prompts';
import { saveInclude, viewSession, type SaveRecord } from './saves';
import { maybeWarmPublicSummary } from './summarizer';
import {
  changed,
  cleanProse,
  FictionError,
  languageSchema,
  previewOf,
  storyScriptSchema,
  unavailable,
  type FictionLanguage,
} from './types';

type LiveTurn = {
  text: string;
  listeners: Set<(text: string) => void>;
  promise: Promise<FictionSession>;
};

const liveTurns = new Map<string, LiveTurn>();
const TURN_TIMEOUT_MS = 90_000;
const HEARTBEAT_MS = 8_000;
const POLL_INTERVAL_MS = 350;
const MAX_POLL_WAIT_MS = 65_000;

function actionFor(head: { choices: string[] }, move: FictionMove): string {
  const raw = move.choice !== undefined ? head.choices[move.choice] : move.text;
  const action = raw?.trim() ?? '';
  if (!action) {
    throw new FictionError(
      'invalid_action',
      400,
      '请重新选择或输入行动。',
      'Choose an option or enter an action.',
    );
  }
  return action;
}

function committedInPath(path: PathNode[], move: FictionMove): boolean {
  const index = path.findIndex((node) => node.actionId === move.actionId);
  if (index < 0) return false;
  const parent = path[index - 1];
  if (!parent || parent.id !== move.headId || path[index].action !== actionFor(parent, move)) {
    throw changed();
  }
  return true;
}

function sanitizeChoices(raw: string[], language: FictionLanguage): [string, string, string] {
  const cleaned: string[] = [];
  for (const item of raw) {
    const normalized = item
      .replace(/^\s*(?:[1-3][.)、:：]|[-•*])\s*/, '')
      .replace(/[。.]+$/, '')
      .trim();
    if (normalized && !cleaned.includes(normalized)) {
      cleaned.push(normalized);
    }
  }
  if (cleaned.length === 3) {
    return [cleaned[0], cleaned[1], cleaned[2]];
  }
  for (const backup of fallbackChoices(language)) {
    if (cleaned.length === 3) break;
    if (!cleaned.includes(backup)) cleaned.push(backup);
  }
  return [cleaned[0], cleaned[1], cleaned[2]];
}

function turnFailed(): FictionError {
  return new FictionError(
    'turn_failed',
    502,
    '续写中断，原存档仍保留。请重试。',
    'Generation stopped. Your save is intact. Please retry.',
  );
}

function storyBusy(): FictionError {
  return new FictionError(
    'story_busy',
    409,
    '这条故事线正在续写，请稍后重新打开。',
    'This path is updating. Reopen it in a moment.',
  );
}

async function waitForPeerReplica(saveId: string, move: FictionMove): Promise<FictionSession> {
  const deadline = Date.now() + MAX_POLL_WAIT_MS;
  while (Date.now() < deadline) {
    await new Promise((resolve) => setTimeout(resolve, POLL_INTERVAL_MS));
    const current = await db.storySave.findUnique({
      where: { id: saveId },
      include: saveInclude,
    });
    if (!current) throw unavailable();
    const path = await loadPath(current.headTurnId);
    if (committedInPath(path, move)) {
      return viewSession(current, path);
    }
    if (current.headTurnId !== move.headId) {
      throw changed();
    }
    const stillActive =
      current.activeActionId === move.actionId &&
      current.leaseUntil &&
      current.leaseUntil.getTime() > Date.now();
    if (!stillActive) {
      throw turnFailed();
    }
  }
  throw storyBusy();
}

function attachLiveTurn(live: LiveTurn, onText: (text: string) => void): Promise<FictionSession> {
  if (live.text) onText(live.text);
  live.listeners.add(onText);
  return live.promise.finally(() => {
    live.listeners.delete(onText);
  });
}

export async function advance(
  canGenerate: boolean,
  initialRecord: SaveRecord,
  move: FictionMove,
  onText: (text: string) => void,
): Promise<FictionSession> {
  const key = `${initialRecord.id}:${move.actionId}`;
  const existingLive = liveTurns.get(key);
  if (existingLive) {
    return attachLiveTurn(existingLive, onText);
  }

  const current = await db.storySave.findUnique({
    where: { id: initialRecord.id },
    include: saveInclude,
  });
  if (!current) throw unavailable();

  const path = await loadPath(current.headTurnId);
  if (committedInPath(path, move)) {
    return viewSession(current, path);
  }

  const head = path.at(-1)!;
  if (head.id !== move.headId || head.ending) {
    throw changed();
  }
  const action = actionFor(head, move);

  if (!canGenerate) {
    throw new FictionError(
      'login_required',
      403,
      '登录后即可续写。',
      'Sign in to continue this story.',
    );
  }
  if (!(await isStoryModelAvailable())) {
    throw new FictionError(
      'model_unavailable',
      503,
      '还未配置续写模型。',
      'Story generation is not configured.',
    );
  }

  const leaseToken = randomUUID();
  const claimed = await db.$executeRaw`
    UPDATE "StorySave"
    SET "leaseToken" = ${leaseToken},
        "leaseUntil" = NOW() + INTERVAL '20 seconds',
        "activeActionId" = ${move.actionId},
        "activeHeadId" = ${move.headId},
        "activeAction" = ${action}
    WHERE id = ${current.id}
      AND "headTurnId" = ${move.headId}
      AND ("leaseUntil" IS NULL OR "leaseUntil" < NOW())
  `;

  if (claimed === 0) {
    const activeLive = liveTurns.get(key);
    if (activeLive) return attachLiveTurn(activeLive, onText);

    const latest = await db.storySave.findUnique({
      where: { id: current.id },
      include: saveInclude,
    });
    if (!latest) throw unavailable();
    const latestPath = await loadPath(latest.headTurnId);
    if (committedInPath(latestPath, move)) {
      return viewSession(latest, latestPath);
    }
    if (latest.headTurnId !== move.headId) {
      throw changed();
    }
    if (
      latest.activeActionId === move.actionId &&
      latest.leaseUntil &&
      latest.leaseUntil.getTime() > Date.now()
    ) {
      return waitForPeerReplica(current.id, move);
    }
    throw storyBusy();
  }

  const listeners = new Set<(text: string) => void>([onText]);
  const live: LiveTurn = {
    text: '',
    listeners,
    promise: Promise.resolve(null as unknown as FictionSession),
  };

  const broadcast = (raw: string) => {
    const formatted = cleanProse(raw);
    if (!formatted || formatted === live.text) return;
    live.text = formatted;
    for (const notify of listeners) {
      try {
        notify(formatted);
      } catch (listenerError) {
        logException('fiction.stream.listener', listenerError, { saveId: current.id });
      }
    }
  };

  const runGeneration = async (): Promise<FictionSession> => {
    const heartbeat = setInterval(() => {
      void db.$executeRaw`
        UPDATE "StorySave"
        SET "leaseUntil" = NOW() + INTERVAL '20 seconds'
        WHERE id = ${current.id} AND "leaseToken" = ${leaseToken}
      `.catch((error) => logException('fiction.lease.heartbeat', error, { saveId: current.id }));
    }, HEARTBEAT_MS);
    heartbeat.unref();

    try {
      const language = languageSchema.parse(current.tree.revision.language);
      const script = storyScriptSchema.parse(current.tree.revision.script);
      const signal = AbortSignal.timeout(TURN_TIMEOUT_MS);
      const startedAt = Date.now();

      // Perspective 1: Omniscient Director updates compact worldState and emits a spoiler-safe StageCue.
      const directorResult = await generateStructured({
        role: 'director',
        system: directorPrompt(language, script),
        messages: directorMessages(path, action),
        schema: directorOutputSchema,
        schemaName: 'fiction_director',
        requestId: `${move.actionId}:director`,
        signal,
      });
      const { worldState, stageCue } = directorResult.data;

      // Perspective 2: Controlled Lens Narrator streams pure literary prose with zero secret access.
      const narratorResult = await streamProse({
        system: narratorPrompt(language, script.public),
        messages: narratorMessages(language, path, action, stageCue),
        requestId: `${move.actionId}:narrator`,
        signal,
        onText: broadcast,
      });
      const content = cleanProse(narratorResult.text);
      if (!content) {
        throw new Error('Narrator returned empty prose content.');
      }

      // Perspective 3: Player-blind Agency generates choices strictly from visible prose (skipped on endings).
      const ending = stageCue.endingTitle?.trim() || null;
      let choices: string[] = [];
      let agencyUsage = undefined;
      let agencyDurationMs = 0;

      if (!ending) {
        try {
          const agencyResult = await generateStructured({
            role: 'agency',
            system: agencyPrompt(language, script.public),
            messages: agencyMessages(path, action, content),
            schema: agencyOutputSchema,
            schemaName: 'fiction_agency',
            requestId: `${move.actionId}:agency`,
            signal,
          });
          choices = sanitizeChoices(agencyResult.data.choices, language);
          agencyUsage = agencyResult.usage;
          agencyDurationMs = agencyResult.durationMs;
        } catch (agencyError) {
          // Never discard already-streamed prose because choice generation hiccupped.
          logException('fiction.agency.fallback', agencyError, {
            saveId: current.id,
            actionId: move.actionId,
          });
          choices = [...fallbackChoices(language)];
        }
      }

      const metrics = {
        totalMs: Date.now() - startedAt,
        directorMs: directorResult.durationMs,
        narratorTtftMs: narratorResult.ttftMs,
        narratorMs: narratorResult.durationMs,
        agencyMs: agencyDurationMs,
        usage: {
          director: directorResult.usage,
          narrator: narratorResult.usage,
          ...(agencyUsage ? { agency: agencyUsage } : {}),
        },
      };

      const saved = await db.$transaction(async (tx) => {
        const freshSave = await tx.storySave.findUnique({
          where: { id: current.id },
          include: saveInclude,
        });
        if (!freshSave) throw unavailable();
        if (freshSave.headTurnId !== move.headId) throw changed();

        const duplicateTurn = await tx.storyTurn.findUnique({
          where: {
            parentId_actionId: {
              parentId: move.headId,
              actionId: move.actionId,
            },
          },
        });

        const turn =
          duplicateTurn ??
          (await tx.storyTurn.create({
            data: {
              id: randomUUID(),
              treeId: current.treeId,
              parentId: move.headId,
              number: head.number + 1,
              actionId: move.actionId,
              action,
              shortcut: move.choice !== undefined,
              worldState,
              stageCue,
              content,
              choices,
              ending,
              metrics,
            },
          }));

        return tx.storySave.update({
          where: { id: current.id },
          data: {
            headTurnId: turn.id,
            turnCount: turn.number,
            ended: Boolean(turn.ending),
            preview: previewOf(turn),
            updatedAt: new Date(),
            leaseToken: null,
            leaseUntil: null,
            activeActionId: null,
            activeHeadId: null,
            activeAction: null,
          },
          include: saveInclude,
        });
      });

      const updatedPath = await loadPath(saved.headTurnId);
      maybeWarmPublicSummary(current.treeId, language, script.public, updatedPath);
      return viewSession(saved, updatedPath);
    } catch (error) {
      await db.$executeRaw`
        UPDATE "StorySave"
        SET "leaseToken" = NULL,
            "leaseUntil" = NULL,
            "activeActionId" = NULL,
            "activeHeadId" = NULL,
            "activeAction" = NULL
        WHERE id = ${current.id} AND "leaseToken" = ${leaseToken}
      `.catch((releaseError) =>
        logException('fiction.lease.release', releaseError, { saveId: current.id }),
      );

      if (error instanceof FictionError) throw error;
      logException('fiction.advance', error, {
        saveId: current.id,
        headId: move.headId,
        actionId: move.actionId,
      });
      throw turnFailed();
    } finally {
      clearInterval(heartbeat);
      liveTurns.delete(key);
    }
  };

  live.promise = runGeneration();
  liveTurns.set(key, live);
  try {
    return await live.promise;
  } finally {
    listeners.delete(onText);
  }
}
