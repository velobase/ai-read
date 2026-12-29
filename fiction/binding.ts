import {
  defineDoc,
  defineDocFamily,
  type ConversationId,
  type DocumentReader,
  type Tx,
} from '@earendil-works/pi-durable';
import type { Context } from '@earendil-works/chord/context';

export type SaveIdentity = {
  id: string;
  revisionId: string;
  userId: string | null;
  guestHash: string | null;
};
// 先落在 Pi 的回执让中断的开局或分支补齐关系表时能找到同一个会话。
export const Creation = defineDocFamily<
  { conversationId: number; origin: string; revisionId: string },
  null
>({
  kind: 'leafread.creation',
  scope: 'session',
  family: true,
  version: 1,
  initial: () => ({ conversationId: 0, origin: '', revisionId: '' }),
  checkpointWhen: () => true,
});
export type NewSave = SaveIdentity & { origin: string };
export type Progress = SaveIdentity & { conversationId: bigint };

// 数字 ID 只在一个 Pi 存储中唯一。分支各自绑定，不能继承父存档身份。
const Binding = defineDoc<{ saveId: string; revisionId: string; reader: string }>({
  kind: 'leafread.save',
  version: 1,
  scope: 'conversation',
  history: 'latest',
  fork: 'initial',
  initial: () => ({ saveId: '', revisionId: '', reader: '' }),
  checkpointWhen: () => true,
});

function reader(save: SaveIdentity) {
  if (save.userId && !save.guestHash) return 'user:' + save.userId;
  if (save.guestHash && !save.userId) return 'guest:' + save.guestHash;
  throw new Error('存档缺少唯一的读者身份。');
}

export async function bindSave(tx: Tx, id: ConversationId, save: NewSave) {
  const receipt = await tx.doc(Creation, save.id, null);
  if (receipt.conversationId) throw new Error('此请求已创建 Pi 会话。');
  receipt.conversationId = id;
  receipt.origin = save.origin;
  receipt.revisionId = save.revisionId;
  const binding = await tx.doc(Binding, id);
  if (binding.saveId) throw new Error('Pi 会话已经绑定存档。');
  Object.assign(binding, { saveId: save.id, revisionId: save.revisionId, reader: reader(save) });
}

export async function verifySave(runtime: DocumentReader, save: Progress, context: Context) {
  const id = Number(save.conversationId) as ConversationId;
  if (!Number.isSafeInteger(id) || id <= 0) throw new Error('Pi 会话编号无效。');
  const binding = await runtime.snapshot(Binding, id, context);
  if (
    binding?.saveId !== save.id ||
    binding.revisionId !== save.revisionId ||
    binding.reader !== reader(save)
  )
    throw new Error('存档与 Pi 会话绑定不一致。请核对恢复来源。');
  return id;
}
