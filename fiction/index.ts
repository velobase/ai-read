import 'server-only';
import type { ContinuationSource, FictionLanguage, FictionMove } from '@/api-client/fiction';
import { advance } from './turns';
import { storyModel } from './pi/models';
import {
  catalog,
  continuations,
  fork,
  ownedSession,
  read,
  rename,
  start,
  startStory,
} from './saves';
import { FictionError, type Owner } from './types';

export { FictionError, type Owner } from './types';
export { sourceOf } from './stories';
export { resumeStories } from './pi/harness';
export { eraseAccountStories } from './erasure';
export { storyModel };

// The host authenticates the reader. Keep database records and Pi handles inside the engine.
export function storiesFor(owner: Owner, { canGenerate }: { canGenerate: boolean }) {
  return {
    async catalog(language: FictionLanguage) {
      return catalog(owner, language, canGenerate && Boolean(await storyModel()));
    },
    async startStory(storyId: string, language: FictionLanguage, requestId: string) {
      return read(await startStory(owner, storyId, language, requestId), canGenerate);
    },
    async continuations(bookId?: string) {
      return continuations(owner, bookId, canGenerate && Boolean(await storyModel()));
    },
    async start(source: ContinuationSource, language: FictionLanguage, requestId: string) {
      if (!canGenerate)
        throw new FictionError(
          'login_required',
          403,
          '请登录后续写。',
          'Sign in to continue writing.',
        );
      if (!(await storyModel()))
        throw new FictionError(
          'model_unavailable',
          503,
          '续写服务暂不可用。',
          'AI writing is unavailable.',
        );
      return read(await start(owner, source, language, requestId), canGenerate);
    },
    async open(id: string) {
      const save = await ownedSession(owner, id);
      return {
        language: save.revision.language,
        read: () => read(save, canGenerate),
        rename: (name: string) => rename(save, name),
        async fork(turnId: string, name: string, requestId: string) {
          return read(await fork(owner, save, turnId, name, requestId), canGenerate);
        },
        advance: (
          move: FictionMove,
          onText: (text: string) => void,
          onUsage?: Parameters<typeof advance>[4],
        ) => advance(canGenerate, save, move, onText, onUsage),
      };
    },
  };
}
