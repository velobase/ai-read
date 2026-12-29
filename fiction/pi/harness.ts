import {
  BACKGROUND_CONTEXT as context,
  awaitWithContext,
  withAbortSignal,
} from '@earendil-works/chord/context';
import { createRegistry, Harness, type EntryId } from '@earendil-works/pi-durable';
import { logException } from '@/logger';
import { bindSave, verifySave, type NewSave, type Progress } from '../binding';
import { readBranch, storyExtension } from './extension';
import { openWorld } from '../memory/world';
import { createStoryModels } from './models';
import { latestScene, scenes, TurnEntry } from '../scene';
import type { FictionTurn } from '../types';

const state = globalThis as typeof globalThis & {
  leafFiction?: Promise<Harness>;
  leafRetry?: NodeJS.Timeout;
  leafMaintenance?: boolean;
  leafDrain?: Promise<void>;
};

// 只负责取得 PostgreSQL 单写连接。接手后未结束的任务由 Pi 自己恢复。
function reconnect() {
  if (state.leafRetry || state.leafMaintenance) return;
  state.leafRetry = setTimeout(() => {
    delete state.leafRetry;
    resumeStories();
  }, 5000).unref();
}

export function resumeStories() {
  if (state.leafMaintenance) return;
  void durable().catch((error) => logException('fiction.resume', error));
}

async function connect() {
  const { postgresStorage } = await import('chord-postgres/pi-durable');
  const models = await createStoryModels();
  const registry = createRegistry();
  registry.install(storyExtension((id) => harness.commit((tx) => readBranch(tx, id), context)));
  const storage = await postgresStorage(
    {
      connection: process.env.DATABASE_URL!,
      schema: 'leaf_fiction',
      owner: 'stories',
      onConnectionLost(error) {
        logException('fiction.connection', error);
        void state.leafFiction
          ?.then((runtime) => runtime.close(context))
          .catch((cause) => logException('fiction.close', cause));
      },
    },
    context,
  );
  const harness: Harness = await Harness.open(
    storage,
    {
      models,
      registry,
      // 由故事扩展从当前分支生成上下文，跳过针对通用聊天记录的自动摘要。
      settings: { compaction: { enabled: false }, stream: { maxRetries: 0 } },
      onReport({ error, ...details }) {
        logException('fiction.harness', error, details);
      },
    },
    context,
  );
  void harness.closed.then((end) => {
    delete state.leafFiction;
    if (end.kind === 'failed') logException('fiction.durable.closed', end.error);
    reconnect();
  });
  harness.resume();
  return harness;
}

// 每个进程只持有一个 Pi 调度器和一个存储写连接，包括 Next 开发服务器的热更新。
export function durable() {
  if (state.leafMaintenance)
    return Promise.reject<Harness>(new Error('互动小说正在清理账号数据。'));
  return (state.leafFiction ??= connect().catch((error) => {
    delete state.leafFiction;
    reconnect();
    throw error;
  }));
}

const unowned = { ownership: { kind: 'ownerless' as const } };

export async function conversationOf(save: Progress) {
  const harness = await durable();
  const id = await verifySave(harness, save, context);
  const conversation = await harness.conversation(id, context);
  if (!conversation) throw new Error('找不到存档对应的 Pi 会话。');
  return conversation;
}

export async function createStory(save: NewSave, turn: FictionTurn, actionId: string) {
  const harness = await durable();
  const conversation = await harness.createConversation(
    {
      ...unowned,
      async init(tx, id) {
        await bindSave(tx, id, save);
        await openWorld(tx, id);
        await tx.appendEntry(TurnEntry, id, {
          data: { turn, actionId, createdAt: new Date().toISOString() },
        });
      },
    },
    context,
  );
  return BigInt(conversation.id);
}

export async function forkStory(parent: Progress, entryId: EntryId, save: NewSave) {
  const conversation = await conversationOf(parent);
  const branch = await conversation.fork(
    entryId,
    {
      ...unowned,
      init: (tx, id) => bindSave(tx, id, save),
    },
    context,
  );
  return BigInt(branch.id);
}

export async function headOf(save: Progress) {
  const harness = await durable();
  const id = await verifySave(harness, save, context);
  return harness.commit((tx) => latestScene(tx, id), context);
}

export async function history(save: Progress) {
  const harness = await durable();
  const id = await verifySave(harness, save, context);
  return harness.commit((tx) => scenes(tx, id), context);
}

// 排空过程中保留读档和现有的生成，新的行动等到注销事务结束。休眠及后台任务由 Pi 恢复。
export const pendingErasure = () => state.leafDrain;

export async function pauseForErasure(ids: Set<bigint>, signal: AbortSignal) {
  signal.throwIfAborted();
  if (state.leafDrain) throw new Error('已有账号正在清理。');
  let resolve!: () => void;
  const waiting = new Promise<void>((done) => {
    resolve = done;
  });
  state.leafDrain = waiting;
  const release = () => {
    if (state.leafDrain !== waiting) return;
    signal.removeEventListener('abort', release);
    delete state.leafMaintenance;
    delete state.leafDrain;
    resumeStories();
    resolve();
  };
  signal.addEventListener('abort', release, { once: true });
  try {
    const draining = withAbortSignal(signal, context);
    const harness = state.leafFiction && (await awaitWithContext(state.leafFiction, draining));
    if (harness) {
      const { tasks } = await awaitWithContext(harness.inspect(draining), draining);
      const active = tasks.filter(
        ({ record, state }) =>
          !ids.has(BigInt(record.conversationId)) && !record.background && state.kind === 'running',
      );
      await awaitWithContext(
        Promise.all(active.map(({ record }) => harness.waitForTask(record.id, draining))),
        draining,
      );
    }
    signal.throwIfAborted();
    state.leafMaintenance = true;
    await harness?.close(draining);
    signal.throwIfAborted();
    return release;
  } catch (error) {
    release();
    throw error;
  }
}
