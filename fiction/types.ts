import type { FictionLanguage, FictionTurn } from '@/api-client/fiction';
export type StoryDefinition = {
  title: string;
  premise: string;
  characters: string;
  direction: string;
  opening: string;
  choices: string[];
};
export type { FictionLanguage, FictionTurn };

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

// 有些模型在 JSON 字符串里将段落分隔符多转义了一次。仅处理连续换行，保留正文中的字面字符。
export function paragraphs(value: string) {
  return value.replace(/(?:(?:\\r)?\\n){2,}/g, '\n\n').replace(/\r\n/g, '\n');
}

export function narrativeLanguage(language: FictionLanguage) {
  return language === 'zh' ? 'natural Simplified Chinese' : 'idiomatic English';
}
