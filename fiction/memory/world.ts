import {
  defineDoc,
  defineDocFamily,
  type CheckpointInfo,
  type ConversationId,
  type Tx,
} from '@earendil-works/pi-durable';
import { z } from 'zod';
import { identity, updateProfile, type Profile } from './characters';

const field = z.string().trim().min(1);
const memoryChange = z.object({
  kind: z.enum(['fact', 'knowledge', 'thread', 'relationship']),
  subject: field,
  key: field,
  value: field,
});

export const noteSchema = z.object({
  sceneSummary: field,
  changes: z.array(memoryChange),
  protagonist: identity,
  pace: z.enum(['quiet', 'progress', 'conflict', 'respite']),
});
export type Note = z.infer<typeof noteSchema>;

export type Change = z.infer<typeof memoryChange>;
type RecordAtTurn = Change & { turn: number };
type Records = { records: RecordAtTurn[] };
type Memory = Records & {
  through: number;
  protagonist?: Profile;
  quiet?: number;
  lastInitiative?: number;
};
type World = Memory & { characters: string[]; pending?: RecordAtTurn[] };

// 角色索引随世界事实一起回溯，分叉时不会读到后来才登场的角色。
const history = {
  scope: 'conversation',
  history: 'rewindable',
  fork: 'asOf',
  checkpointWhen: (_: unknown, __: unknown, info: CheckpointInfo) => info.deltasSinceBase >= 63,
} as const;

const world = defineDoc<World>({
  ...history,
  kind: 'leafread.memory',
  version: 2,
  initial: () => ({ through: 0, records: [], characters: [] }),
  migrate(value, version) {
    if (version !== 1) throw new Error(`未知的剧情记忆版本 ${version}。`);
    const { through, records } = z
      .object({
        through: z.number().int(),
        records: z.array(memoryChange.extend({ turn: z.number().int() })),
      })
      .parse(value);
    return { through, records: [], characters: [], pending: records };
  },
});

const threads = defineDoc<Records>({
  ...history,
  kind: 'leafread.threads',
  version: 1,
  initial: () => ({ records: [] }),
});

const knowledge = defineDocFamily<Records, null>({
  ...history,
  kind: 'leafread.knowledge',
  family: true,
  version: 1,
  initial: () => ({ records: [] }),
});

async function recordsFor(tx: Tx, id: ConversationId, state: World, { kind, subject }: Change) {
  if (kind === 'fact' || kind === 'relationship') return state.records;
  if (kind === 'thread') return (await tx.doc(threads, id)).records;
  if (!state.characters.includes(subject)) state.characters.push(subject);
  return (await tx.doc(knowledge, id, subject, null)).records;
}

export async function openWorld(tx: Tx, id: ConversationId) {
  const state = await tx.doc(world, id);
  // Pi 的 migrate 只转换单份文档。首次打开旧切点时，在同一事务内完成拆分。
  if (state.pending) {
    for (const row of state.pending) {
      const records = await recordsFor(tx, id, state, row);
      records.push({ ...row });
    }
    delete state.pending;
  }
  return state;
}

export async function readMemory(tx: Tx, id: ConversationId): Promise<Memory> {
  const state = await openWorld(tx, id);
  // 事务提交会撤销草稿代理，只把可独立持有的值交给叙事模型。
  const records: RecordAtTurn[] = [];
  function collect(doc: Records) {
    for (const row of doc.records) records.push({ ...row });
  }
  collect(state);
  collect(await tx.doc(threads, id));
  for (const subject of state.characters) collect(await tx.doc(knowledge, id, subject, null));
  return { through: state.through, records, protagonist: { ...state.protagonist } };
}

export async function remember(
  tx: Tx,
  id: ConversationId,
  number: number,
  note: Note,
  shortcuts: boolean,
) {
  const state = await openWorld(tx, id);
  if (state.through + 1 !== number) throw new Error('剧情存档和记忆所在回合不一致。');
  state.protagonist = updateProfile(state.protagonist, note.protagonist);
  for (const change of note.changes) {
    const { kind, subject, key, value } = change;
    const row = { kind, subject, key, value, turn: number };
    const records = await recordsFor(tx, id, state, row);
    const index = records.findIndex(
      (item) => item.kind === kind && item.subject === subject && item.key === key,
    );
    if (index < 0) records.push(row);
    else if (records[index].value !== value) records[index] = row;
  }
  state.through = number;
  state.quiet = note.pace === 'quiet' ? (state.quiet ?? 0) + 1 : 0;
  if (note.pace === 'respite') return;
  if (state.quiet >= 3) return 'quiet' as const;
  if (shortcuts && number - (state.lastInitiative ?? 0) >= 4) return 'shortcuts' as const;
}

// 用正式回合 UUID 取回当时的增量，供切点补记和向量索引复用。绝不复制母线最新状态。
export const noteByTurn = defineDocFamily<{ note?: Note }, null>({
  kind: 'leafread.note',
  scope: 'conversation',
  family: true,
  version: 1,
  history: 'latest',
  fork: 'initial',
  initial: () => ({}),
  checkpointWhen: () => true,
});
