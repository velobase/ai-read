import { BACKGROUND_CONTEXT as context } from '@earendil-works/chord/context';
import {
  configure,
  ConversationBusy,
  type ConversationView,
  type LiveState,
} from '@earendil-works/pi-durable';
import {
  continuationDirection,
  type FictionMove,
  type FictionSession,
  type FictionTurn,
} from '@/api-client/fiction';
import { database } from '@/prisma/database';
import { logException } from '@/logger';
import { conversationOf, durable, history, pendingErasure } from './pi/harness';
import { storyModel } from './pi/models';
import { preview } from './output';
import { ActionEntry, changed, latestScene, type Episode } from './scene';
import { view, type Save } from './saves';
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

// 分支共享前缀中的剧情，但 Pi submission 属于各自的会话。重放时也要验证父节点和行动。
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

async function notifyStory(session: Save, episodes: Episode[], action: string) {
  if (!session.userId) return;
  const scene = episodes.find((e) => e.actionId === action);
  if (!scene) return;
  // A retried Pi request must not notify the reader twice.
  try {
    await database.$executeRaw`INSERT INTO outreach_event(id,user_id,kind,target_id)
      SELECT concat(${session.id}::text,':',${action}::text,':',k),${session.userId},k,${session.id}
      FROM unnest(${scene.turn.ending ? ['story_ready', 'ending'] : ['story_ready']}::text[]) k
      ON CONFLICT DO NOTHING`;
  } catch (error) {
    logException('outreach.story', error, { saveId: session.id, action });
  }
}

export async function advance(
  canGenerate: boolean,
  session: Save,
  move: FictionMove,
  onText: (text: string) => void,
  onUsage?: (usage: Episode['usage']) => void,
): Promise<FictionSession> {
  await pendingErasure();
  const episodes = await history(session);
  if (committed(episodes, move)) {
    await notifyStory(session, episodes, move.actionId);
    onUsage?.(episodes.find((e) => e.actionId === move.actionId)?.usage);
    return view(session, episodes);
  }
  const head = episodes.at(-1)!.turn;
  if (head.id !== move.headId || head.ending) throw changed();
  const action = actionFor(head, move);
  if (!canGenerate)
    throw new FictionError(
      'login_required',
      403,
      '登录后即可续写。',
      'Sign in to continue this story.',
    );
  const model = await storyModel();
  if (!model)
    throw new FictionError(
      'model_unavailable',
      503,
      '还未配置续写模型。',
      'Story generation is not configured.',
    );

  const conversation = await conversationOf(session);
  const { headId, actionId } = move;
  const id = await conversation.commit(async (tx) => {
    const prior = await tx.submissionByRequest(conversation.id, actionId);
    if (prior) {
      const input =
        prior.entry === undefined ? undefined : await tx.entry(ActionEntry, prior.entry);
      if (input?.data.headId !== headId || input.data.action !== action) throw changed();
      return prior.id;
    }
    if ((await latestScene(tx, conversation.id)).turn.id !== headId) throw changed();
    await configure(tx, conversation.id, { model });
    try {
      // 已经取得会话的请求也要服从排空边界。不能在 Pi 事务内等待清理。
      if (pendingErasure()) throw new ConversationBusy(conversation.id);
      return await conversation.admit(tx, {
        type: 'input',
        content: action,
        entry: {
          kind: ActionEntry.kind,
          data: {
            actionId,
            headId,
            action,
            shortcut:
              move.choice !== undefined ||
              (session.source !== null && continuationDirection(action) === null),
          },
        },
        requestId: actionId,
        whenBusy: 'reject',
      });
    } catch (error) {
      if (!(error instanceof ConversationBusy)) throw error;
      throw new FictionError(
        'story_busy',
        409,
        '正在续写，请稍后重新打开。',
        'Writing is in progress. Reopen it in a moment.',
      );
    }
  }, context);

  const submission = await (await durable()).submission(id, context);
  if (!submission) throw new Error('找不到刚提交的 Pi 续写任务。');
  const show = preview(onText);
  function render(value: ConversationView) {
    const live = value.docs['pi.live'] as LiveState | undefined;
    if (live?.run?.inputs.includes(id)) show(live.generation?.message);
  }
  const watch = await conversation.watch(context, { min: 1, max: 2 });
  try {
    render(watch.value);
    watch.start(async (call) => {
      if (call.kind === 'value') render(call.value);
    });
    const result = await submission.wait(context);
    const updated = await history(session);
    // Pi 可以结算一个没有通过扩展校验的回答。只有对应的正式剧情落库后才向客户端确认。
    if (!committed(updated, move)) {
      logException('fiction.submission', new Error('Pi 续写未提交剧情。', { cause: result }), {
        actionId,
        conversationId: conversation.id,
        submissionId: id,
      });
      throw new FictionError(
        'turn_failed',
        502,
        '续写中断，原存档仍保留。请重试。',
        'Generation stopped. Your save is intact. Please retry.',
      );
    }
    await notifyStory(session, updated, move.actionId);
    onUsage?.(updated.find((e) => e.actionId === move.actionId)?.usage);
    return view(session, updated);
  } finally {
    await watch.stop();
  }
}
