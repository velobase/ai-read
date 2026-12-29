import {
  defineEntry,
  LiveDoc,
  type ConversationId,
  type Cursor,
  type EntryId,
  type EntryRecord,
  type Tx,
} from '@earendil-works/pi-durable';
import { z } from 'zod';
import { FictionError } from './types';

const data = z.object({
  turn: z.object({
    id: z.uuid(),
    number: z.number().int().nonnegative(),
    content: z.string(),
    action: z.string().nullable(),
    choices: z.array(z.string()),
    ending: z.string().nullable(),
  }),
  actionId: z.uuid(),
  shortcut: z.boolean().optional(),
  usage: z.object({ input: z.number(), output: z.number(), cache: z.number() }).optional(),
  createdAt: z.string(),
});
type Scene = z.infer<typeof data>;
export type Episode = Scene & { entryId: EntryId; origin: ConversationId };

// 小说中的尝试、对白是剧情上下文。书内的写作方向只引导当次生成，不作为正文事实。
export function sceneContext(turn: Scene['turn'], isContinuation: boolean) {
  const { number, content, action } = turn;
  return isContinuation ? { number, content } : { number, action, content };
}

export const TurnEntry = defineEntry<Scene>('leafread.turn');
export const ActionEntry = defineEntry<{
  actionId: string;
  headId: string;
  action: string;
  shortcut: boolean;
}>('leafread.action');

export async function pendingAction(tx: Tx, id: ConversationId) {
  const { run } = await tx.doc(LiveDoc, id);
  if (run?.first === undefined) return;
  const input = await tx.entry(ActionEntry, run.first);
  if (!input) throw new Error('Pi 正在运行的回合缺少续写请求。');
  return input.data;
}

export function sceneOf(entry: EntryRecord): Episode | null {
  if (!TurnEntry.is(entry)) return null;
  return { entryId: entry.id, origin: entry.conversationId, ...data.parse(entry.data) };
}

export const changed = () =>
  new FictionError(
    'story_changed',
    409,
    '存档已经更新，请重新打开。',
    'This save changed. Please reopen it.',
  );

// Pi 还记录输入、系统消息和未通过校验的回答。只有已提交的剧情条目能作为存档进度。
export async function recentScenes(
  tx: Tx,
  conversationId: ConversationId,
  count: number,
  through = Infinity,
) {
  const result: Episode[] = [];
  let cursor: Cursor | undefined;
  do {
    const page = await tx.scanEntries(
      { conversationId, order: 'descending' },
      Math.max(8, count * 4),
      cursor,
    );
    for (const entry of page.items) {
      const scene = sceneOf(entry);
      if (!scene || scene.turn.number > through) continue;
      if (result.length && result.at(-1)!.turn.number !== scene.turn.number + 1)
        throw new Error('该存档的 Pi 剧情记录不完整。');
      result.push(scene);
      if (result.length === count) return result.reverse();
    }
    cursor = page.next;
  } while (cursor);
  if (!result.length) throw new Error('找不到存档对应的 Pi 剧情条目。');
  return result.reverse();
}

export async function latestScene(tx: Tx, conversationId: ConversationId) {
  return (await recentScenes(tx, conversationId, 1))[0];
}

export async function scenes(tx: Tx, conversationId: ConversationId) {
  const result: Episode[] = [];
  let cursor: Cursor | undefined;
  do {
    const page = await tx.scanEntries({ conversationId, order: 'ascending' }, 256, cursor);
    for (const entry of page.items) {
      const scene = sceneOf(entry);
      if (scene) result.push(scene);
    }
    cursor = page.next;
  } while (cursor);
  if (!result.length || result.some(({ turn }, i) => turn.number !== i))
    throw new Error('该存档的 Pi 剧情记录不完整。');
  return result;
}
