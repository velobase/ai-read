import { reportBillingFailure } from './billing-events';
import { isPublicCover } from './public-assets';
import type { Book } from '../reading/types';

export type FictionLanguage = 'zh' | 'en';
export const naturalPrompt = (language: FictionLanguage) =>
  language === 'zh' ? '继续' : 'Continue';

export function continuationDirection(action: string | null) {
  return action && !/^(继续|continue)$/i.test(action.trim()) ? action : null;
}

export type ContinuationSource = {
  bookId: string;
  bookTitle: string;
  chapterId: string;
  chapterTitle: string;
  paragraphId: string;
  excerpt: string;
};
export type ContinuationAnchor = Omit<ContinuationSource, 'excerpt'>;

// Never substitute a whole chapter when pagination has not resolved the current paragraph.
export function continuationSource(
  book: Book,
  chapterIndex: number,
  paragraphId: string,
): ContinuationSource | null {
  const chapter = book.chapters[chapterIndex];
  if (!chapter) return null;
  const index = chapter.paragraphs.findIndex((paragraph) => paragraph.id === paragraphId);
  if (index < 0) return null;
  const excerpt = chapter.paragraphs
    .slice(0, index + 1)
    .map((paragraph) => paragraph.text)
    .join('\n\n')
    .trim();
  if (!excerpt) return null;
  return {
    bookId: book.id,
    bookTitle: book.title,
    chapterId: chapter.id,
    chapterTitle: chapter.title,
    paragraphId,
    excerpt,
  };
}

export type FictionStory = {
  id: string;
  title: string;
  genre: string;
  blurb: string;
  cover?: string;
  published: boolean;
};
export type FictionCatalog = ContinuationLibrary & { stories: FictionStory[] };

export type FictionSave = {
  id: string;
  storyId: string;
  /** A saved edition that is not in the current public shelf. */
  story?: FictionStory;
  title: string;
  source?: ContinuationAnchor;
  language: FictionLanguage;
  name: string;
  headId: string;
  number: number; // 开篇为 0
  ended: boolean;
  updatedAt: string;
  preview: string;
};
export type FictionTurn = {
  id: string;
  number: number;
  action: string | null;
  content: string;
  choices: string[];
  ending: string | null;
};
export type FictionSession = {
  save: FictionSave;
  turns: FictionTurn[];
  pending?: FictionMove & { text: string };
};
export type ContinuationLibrary = {
  saves: FictionSave[];
  canGenerate: boolean;
};
export type FictionRequest = (path: string, init: RequestInit) => Promise<Response>;
export type FictionMove = {
  sessionId: string;
  headId: string;
  actionId: string;
} & ({ choice: number; text?: never } | { text: string; choice?: never });
export interface FictionClient {
  catalog(language: FictionLanguage, signal?: AbortSignal): Promise<FictionCatalog>;
  startStory(
    storyId: string,
    language: FictionLanguage,
    signal?: AbortSignal,
  ): Promise<FictionSession>;
  continuations(bookId?: string, signal?: AbortSignal): Promise<ContinuationLibrary>;
  start(
    source: ContinuationSource,
    language: FictionLanguage,
    signal?: AbortSignal,
  ): Promise<FictionSession>;
  read(sessionId: string, signal?: AbortSignal): Promise<FictionSession>;
  fork(
    sessionId: string,
    turnId: string,
    name: string,
    signal?: AbortSignal,
  ): Promise<FictionSession>;
  rename(sessionId: string, name: string, signal?: AbortSignal): Promise<FictionSave>;
  advance(
    move: FictionMove,
    onText: (fullText: string) => void,
    signal?: AbortSignal,
  ): Promise<FictionSession>;
}

type FictionFailure = { error: string; message: string; code?: string };
type FictionFrame =
  | { type: 'text'; text: string }
  | { type: 'done'; session: FictionSession }
  | ({ type: 'error' } & FictionFailure);

function failure(body: FictionFailure, status = 0) {
  reportBillingFailure(status, body);
  return Object.assign(new Error(body.message || body.error), { code: body.code || body.error });
}

// 网络身份和取消由宿主处理。两端都只接收公开正文，以及事务成功后的完整存档。
// 同一开局或分支在响应丢失时沿用请求编号。确认成功后，下一次点击才会创建另一个存档。
export function saveRequests(uuid: () => string, scope: () => string) {
  let pending: { key: string; requestId: string } | undefined;
  return async (payload: object, send: (requestId: string) => Promise<FictionSession>) => {
    const key = JSON.stringify([scope(), payload]);
    if (pending?.key !== key) pending = { key, requestId: uuid() };
    const current = pending;
    const result = await send(current.requestId);
    if (pending === current) pending = undefined;
    return result;
  };
}

export function createFictionClient(
  request: FictionRequest,
  create: ReturnType<typeof saveRequests>,
): FictionClient {
  async function call(path: string, signal?: AbortSignal, payload?: object) {
    const key =
      payload &&
      ('actionId' in payload
        ? payload.actionId
        : 'requestId' in payload
          ? payload.requestId
          : null);
    const response = await request('/api/continuations' + path, {
      method: payload ? 'POST' : 'GET',
      signal,
      headers: payload
        ? {
            'Content-Type': 'application/json',
            ...(typeof key === 'string' ? { 'Idempotency-Key': key } : {}),
          }
        : {},
      body: payload ? JSON.stringify(payload) : undefined,
    });
    if (!response.ok) throw failure(await response.json(), response.status);
    return response;
  }
  function createSave(payload: object, signal?: AbortSignal) {
    return create(payload, async (requestId) =>
      (await call('', signal, { ...payload, requestId })).json(),
    );
  }
  return {
    async catalog(language, signal) {
      const data: FictionCatalog = await (await call('?catalog=' + language, signal)).json();
      for (const story of data.stories) {
        if (!isPublicCover(story.cover, 'fiction')) delete story.cover;
      }
      for (const { story } of data.saves) {
        if (story && !isPublicCover(story.cover, 'fiction')) delete story.cover;
      }
      return data;
    },
    async startStory(storyId, language, signal) {
      return createSave({ op: 'startStory', storyId, language }, signal);
    },
    async continuations(bookId, signal) {
      const query = bookId === undefined ? '' : '?bookId=' + encodeURIComponent(bookId);
      return (await call(query, signal)).json();
    },
    async read(sessionId, signal) {
      return (await call('?sessionId=' + encodeURIComponent(sessionId), signal)).json();
    },
    async start(source, language, signal) {
      return createSave({ op: 'start', source, language }, signal);
    },
    async rename(sessionId, name, signal) {
      return (await call('', signal, { op: 'rename', sessionId, name })).json();
    },
    async fork(sessionId, turnId, name, signal) {
      return createSave({ op: 'fork', sessionId, turnId, name }, signal);
    },
    async advance(move, onText, signal) {
      const response = await call('', signal, { ...move, op: 'turn' });
      const reader = response.body?.getReader();
      if (!reader) throw new Error('empty_response');
      const decoder = new TextDecoder();
      let buffer = '';
      try {
        while (true) {
          const { value, done } = await reader.read();
          buffer += decoder.decode(value, { stream: !done });
          const lines = buffer.split('\n');
          buffer = lines.pop()!;
          for (const line of lines) {
            if (!line) continue;
            const frame: FictionFrame = JSON.parse(line);
            if (frame.type === 'error') throw failure(frame);
            if (frame.type === 'done') return frame.session;
            if (frame.type === 'text') onText(frame.text);
          }
          if (done) throw new Error('incomplete_response');
        }
      } finally {
        reader.releaseLock();
      }
    },
  };
}
