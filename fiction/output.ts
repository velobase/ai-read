import { z } from 'zod';
import { paragraphs } from './types';

// Vertex can sort JSON properties alphabetically during constrained decoding.
// Keep the prose before the choices in either schema order or lexical order.
export const turnSchema = z.object({
  body: z.string().min(1).describe('The full new passage, in plain paragraphs.'),
  choices: z.array(z.string().min(1)),
  ending: z.string().nullable(),
});

export function parseTurn(turn: z.infer<typeof turnSchema>) {
  const content = paragraphs(turn.body).trim();
  const choices = turn.choices.map((value) => value.trim());
  const ending = turn.ending?.trim() || null;
  if (!content) throw new Error('剧情续写未返回正文。', { cause: turn });
  if (ending ? choices.length !== 0 : choices.length !== 3)
    throw new Error('剧情续写的结局与选项不一致。', { cause: turn });
  if (choices.includes('') || choices.length !== new Set(choices).size)
    throw new Error('剧情续写返回空白或重复的选项。', { cause: turn });
  return { content, choices, ending };
}
