import 'server-only';
import type { ContinuationSource, FictionLanguage, FictionMove } from '@/api-client/fiction';
import { advance, type Access } from './turns';
import { storyModels } from './provider';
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
export { eraseAccountStories } from './erasure';
export function storiesFor(owner: Owner, access: Access) {
  const { canGenerate, platform, billing } = access;
  let resolved: ReturnType<typeof storyModels> | undefined;
  const models = () => (resolved ??= storyModels(billing, platform, !!owner.userId));
  return {
    async catalog(language: FictionLanguage) {
      return catalog(owner, language, canGenerate && Boolean(await models()));
    },
    async startStory(storyId: string, language: FictionLanguage, requestId: string) {
      return read(await startStory(owner, storyId, language, requestId), {
        platform,
        started: true,
      });
    },
    async continuations(bookId?: string) {
      return continuations(owner, bookId, canGenerate && Boolean(await models()));
    },
    async start(source: ContinuationSource, language: FictionLanguage, requestId: string) {
      if (!canGenerate)
        throw new FictionError(
          'login_required',
          403,
          '请登录后续写。',
          'Sign in to continue writing.',
        );
      if (!(await models()))
        throw new FictionError(
          'model_unavailable',
          503,
          '续写服务暂不可用。',
          'AI writing is unavailable.',
        );
      return read(await start(owner, source, language, requestId));
    },
    async open(id: string) {
      const save = await ownedSession(owner, id);
      return {
        language: save.revision.language,
        read: () => read(save, { platform }),
        rename: (name: string) => rename(save, name),
        async fork(turnId: string, name: string, requestId: string) {
          return read(await fork(owner, save, turnId, name, requestId));
        },
        advance: async (move: FictionMove) => advance(access, save, move, await models()),
      };
    },
  };
}
