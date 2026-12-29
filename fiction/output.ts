import { z } from 'zod';
import { paragraphs } from './types';

export const turnSchema = z.object({
  content: z.string(),
  choices: z.array(z.string()),
  ending: z.string().nullable(),
});

export function parseTurn(turn: z.infer<typeof turnSchema>) {
  const content = paragraphs(turn.content).trim();
  const choices = turn.choices.map((value) => value.trim());
  const ending = turn.ending?.trim() || null;
  if (!content) throw new Error('剧情续写未返回正文。', { cause: turn });
  if (ending ? choices.length !== 0 : choices.length !== 3)
    throw new Error('剧情续写的结局与选项不一致。', { cause: turn });
  if (choices.includes('') || choices.length !== new Set(choices).size)
    throw new Error('剧情续写返回空白或重复的选项。', { cause: turn });
  return { content, choices, ending };
}
