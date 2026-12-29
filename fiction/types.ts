import { z } from 'zod';
import type { FictionLanguage, FictionTurn } from '@/api-client/fiction';

export type { FictionLanguage, FictionTurn };

const nonEmpty = z.string().trim().min(1);

export const languageSchema = z.enum(['zh', 'en']);

export const storyScriptSchema = z.strictObject({
  catalog: z.strictObject({
    title: nonEmpty,
    genre: nonEmpty,
    blurb: nonEmpty,
  }),
  public: z.strictObject({
    voice: nonEmpty,
    setting: nonEmpty,
    visibleCast: nonEmpty,
    opening: nonEmpty,
    choices: z.array(nonEmpty).min(1),
  }),
  secret: z.strictObject({
    truth: nonEmpty,
    clock: nonEmpty,
    hiddenCast: nonEmpty,
    endings: nonEmpty,
  }),
});

export type StoryScript = z.infer<typeof storyScriptSchema>;
export type PublicStory = StoryScript['public'];
export type SecretStory = StoryScript['secret'];

export const characterStateSchema = z.strictObject({
  name: nonEmpty,
  status: nonEmpty,
  knows: nonEmpty,
  unawareOf: nonEmpty,
});

export const worldStateSchema = z.strictObject({
  clock: nonEmpty,
  location: nonEmpty,
  protagonist: nonEmpty,
  facts: z.array(nonEmpty).max(16),
  characters: z.array(characterStateSchema).max(8),
  activeThreads: z.array(nonEmpty).max(10),
  verbatimTerms: z.array(nonEmpty).max(10),
});

export type WorldState = z.infer<typeof worldStateSchema>;

export const stageCueSchema = z.strictObject({
  presentCast: z.array(nonEmpty).max(6),
  outcome: nonEmpty,
  observableClues: z.array(nonEmpty).max(3),
  npcBehavior: nonEmpty,
  clockStep: nonEmpty,
  endingTitle: z.string().trim().min(1).nullable(),
});

export type StageCue = z.infer<typeof stageCueSchema>;

export function initialWorldState(script: StoryScript, language: FictionLanguage): WorldState {
  return {
    clock: language === 'zh' ? '开场初始时刻' : 'Opening moment',
    location: script.public.setting,
    protagonist: script.public.visibleCast,
    facts: [],
    characters: [],
    activeThreads: [],
    verbatimTerms: [],
  };
}

export class FictionError extends Error {
  constructor(
    public code: string,
    public status: number,
    public zh: string,
    public en: string,
  ) {
    super(code);
    this.name = 'FictionError';
  }
}

export type Owner = { userId: string; guestHash: null } | { userId: null; guestHash: string };

export const changed = () =>
  new FictionError(
    'story_changed',
    409,
    '存档已经更新，请重新打开。',
    'This save changed. Please reopen it.',
  );

export const unavailable = () =>
  new FictionError('story_missing', 404, '未找到作品或存档。', 'Story or save not found.');

export function cleanProse(value: string): string {
  return value
    .replace(/\r\n/g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

export function previewOf(turn: {
  ending: string | null;
  action: string | null;
  content: string;
}): string {
  return (turn.ending || turn.action || turn.content.split('\n')[0] || '').trim();
}
