import 'server-only';
import type { FictionLanguage, FictionMove } from '@/api-client/fiction';
import { advance } from './advance';
import { isStoryModelAvailable } from './llm';
import { catalog, fork, ownedSession, read, rename, start } from './saves';
import { languageSchema, type Owner } from './types';

export { FictionError, type Owner } from './types';

export function storiesFor(owner: Owner, { canGenerate }: { canGenerate: boolean }) {
  return {
    async catalog(language: FictionLanguage) {
      return catalog(owner, language, canGenerate && (await isStoryModelAvailable()));
    },
    async start(storyId: string, language: FictionLanguage, requestId: string) {
      return read(await start(owner, storyId, language, requestId));
    },
    async open(id: string) {
      const save = await ownedSession(owner, id);
      return {
        language: languageSchema.parse(save.tree.revision.language),
        read: () => read(save),
        rename: (name: string) => rename(save, name),
        async fork(turnId: string, name: string, requestId: string) {
          return read(await fork(owner, save, turnId, name, requestId));
        },
        advance: (move: FictionMove, onText: (text: string) => void) =>
          advance(canGenerate, save, move, onText),
      };
    },
  };
}
