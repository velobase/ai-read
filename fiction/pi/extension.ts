import { continuationDirection } from '@/api-client/fiction';
import { randomUUID } from 'node:crypto';
import { normalizeContext } from '@earendil-works/pi-ai/utils/transcript';
import {
  defineExtension,
  defineTask,
  GenerationTask,
  hook,
  hookTask,
  type ConversationId,
  type Tx,
} from '@earendil-works/pi-durable';
import { InitiativeTask, opportunityFor } from '../agents/director';
import { noteByTurn, readMemory } from '../memory/world';
import { logStoryResponse } from './models';
import { parseTurn, type TurnOutput } from '../output';
import { instructions } from '../agents/writer';
import { IndexSceneTask, recall } from '../memory/recall';
import { MemoryTask, scheduleMemory } from '../agents/memory';
import { storyFor } from '../stories';
import { changed, latestScene, pendingAction, scenes, TurnEntry } from '../scene';

async function currentAction(tx: Tx, id: ConversationId) {
  const input = await pendingAction(tx, id);
  if (!input) throw new Error('Pi 会话中没有正在进行的续写。');
  return input;
}

// onYield 的子任务在读者的 Submission 结算之前执行。任务完成和剧情前进是同一次提交。
const CommitTurn = defineTask<
  TurnOutput & { usage?: { input: number; output: number; cache: number } },
  { phase: 'commit' },
  null
>({
  name: 'leafread.commitTurn',
  version: 1,
  initial: () => ({ phase: 'commit' }),
  phases: {
    async commit(task, runtime, context) {
      const id = runtime.conversationId;
      await runtime.commit(async (tx) => {
        const { actionId, headId, action, shortcut } = await currentAction(tx, id);
        const { turn: head } = await latestScene(tx, id);
        if (head.id !== headId || head.ending) throw changed();
        const { content, choices, ending } = task.input;
        const turn = {
          content,
          choices,
          ending,
          id: randomUUID(),
          number: head.number + 1,
          action,
        };
        await scheduleMemory(tx, id, turn.number);
        await tx.appendEntry(TurnEntry, id, {
          data: {
            turn,
            actionId,
            shortcut,
            usage: task.input.usage,
            createdAt: new Date().toISOString(),
          },
        });
        return { status: 'terminal', outcome: { status: 'completed', result: null } };
      }, context);
    },
  },
  async abort(_task, runtime, context) {
    await runtime.commit(() => ({ status: 'terminal', outcome: { status: 'aborted' } }), context);
  },
});

export async function readBranch(tx: Tx, id: ConversationId) {
  const input = await currentAction(tx, id);
  const episodes = await scenes(tx, id);
  const head = episodes.at(-1)!.turn;
  const memory = await readMemory(tx, id);
  if (head.id !== input.headId || memory.through > head.number) throw changed();
  const opportunity = await opportunityFor(tx, id, head.id);
  // 先在同一事务中取得可用摘要。由已验证的存档类型决定是否用它进行自然续写。
  const summary =
    input.shortcut && head.number > 1 && memory.through === head.number
      ? (await tx.doc(noteByTurn, id, head.id, null)).note?.sceneSummary
      : undefined;
  return { input, summary, episodes, memory, opportunity };
}

export function storyExtension(load: (id: ConversationId) => ReturnType<typeof readBranch>) {
  return defineExtension({
    name: 'leafread.story',
    tasks: [CommitTurn, MemoryTask, InitiativeTask, IndexSceneTask],
    hooks: [
      hook(GenerationTask, {
        async beforeRequest(_request, api, context) {
          const [
            { input, summary, episodes, memory, opportunity },
            { definition, language, isContinuation },
          ] = await Promise.all([
            load(api.conversationId),
            storyFor(api, BigInt(api.conversationId), context),
          ]);
          const { title, premise, characters, direction } = definition;
          const story = { title, premise, characters, direction };
          const { action, actionId } = input;
          const intent = isContinuation
            ? { readerDirection: continuationDirection(action) }
            : { action };
          // 嵌入检索在事务外进行。每次只将当前分支的正式剧情和记忆投影给模型。
          const branch = await recall(
            memory,
            episodes,
            intent,
            summary,
            actionId,
            context.abortSignal,
          );
          return normalizeContext({
            systemPrompt: instructions(language, isContinuation),
            messages: [
              {
                role: 'user',
                content: JSON.stringify({ story, branch, opportunity, ...intent }),
                timestamp: api.now(),
              },
            ],
          });
        },
        onYield(answer, api) {
          try {
            const { input, output, cacheRead, cacheWrite } = answer.usage;
            return {
              kind: 'tasks',
              tasks: [
                hookTask(CommitTurn, {
                  ...parseTurn(answer),
                  usage: { input: input + cacheWrite, output, cache: cacheRead },
                }),
              ],
            };
          } catch (error) {
            logStoryResponse(error, answer, {
              taskId: api.taskId,
              conversationId: api.conversationId,
            });
            throw error;
          }
        },
      }),
    ],
  });
}
