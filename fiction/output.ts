import type { AssistantMessage } from '@earendil-works/pi-ai';
import { StreamingJsonParser } from '@earendil-works/pi-ai/utils/streaming-json';
import { contentText } from '@earendil-works/pi-ai/utils/text';
import { z } from 'zod';
import { paragraphs } from './types';

const turnSchema = z.object({
  content: z.string(),
  choices: z.array(z.string()),
  ending: z.string().nullable(),
});

export const responseFormat = {
  type: 'json_schema',
  json_schema: {
    name: 'fiction_turn',
    strict: true,
    schema: z.toJSONSchema(turnSchema, { target: 'draft-7' }),
  },
};

export function parseTurn(message: AssistantMessage) {
  if (message.stopReason !== 'stop') {
    throw new Error(`剧情续写未完成（${message.stopReason}）。`, { cause: message });
  }
  const turn = turnSchema.parse(JSON.parse(contentText(message.content, '')));
  const content = paragraphs(turn.content).trim();
  const choices = turn.choices.map((value) => value.trim());
  const ending = turn.ending?.trim() || null;
  if (!content) throw new Error('剧情续写未返回正文。');
  if (ending ? choices.length !== 0 : choices.length !== 3) {
    throw new Error('剧情续写的结局与选项不一致。');
  }
  if (choices.includes('') || choices.length !== new Set(choices).size) {
    throw new Error('剧情续写返回空白或重复的选项。');
  }
  return { content, choices, ending };
}

export type TurnOutput = ReturnType<typeof parseTurn>;

// Pi 的 watch 推送最新快照。正常追加时只解析差量，重试时丢弃上次的半截 JSON。
export function preview(onText: (text: string) => void) {
  let parser = new StreamingJsonParser();
  let previous = '';
  let displayed = '';
  return (message: AssistantMessage | undefined) => {
    if (!message) return;
    const current = contentText(message.content, '');
    if (current === previous) return;
    if (!current.startsWith(previous)) {
      parser = new StreamingJsonParser();
      previous = '';
    }
    parser.append(current.slice(previous.length));
    previous = current;
    const partial = parser.snapshot();
    if (
      !partial ||
      typeof partial !== 'object' ||
      !('content' in partial) ||
      typeof partial.content !== 'string'
    )
      return;
    const text = paragraphs(partial.content);
    if (text && displayed !== text) {
      displayed = text;
      onText(text);
    }
  };
}
