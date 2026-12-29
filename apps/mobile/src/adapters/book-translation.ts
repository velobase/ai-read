import { reportBillingFailure } from '@/api-client/billing-events';
import { randomUUID } from 'expo-crypto';
import { aiIdentityHeaders, billingCountryHeaders, isGuestLimit } from './billing-identity';
import { serviceFetch } from './service-fetch';
import {
  effectiveBookLanguage,
  editionNoteKey,
  sha256,
  utf8,
  translationSource,
  translationBookSource,
  translationChapterFingerprint,
  TRANSLATION_SOURCE_SCHEME,
  type Book,
  type ChapterTranslation,
  type TranslationManifest,
  type TranslationEdition,
  type SavedTranslationVersion,
} from '@/reading';
import { accountRevision, accountSnapshot, requestScope } from './account';
import { openLibraryDatabase } from './database';
import {
  ensureBookTranslationMigration,
  importTranslationVersions,
  notifyTranslationStore,
  type TranslationStoreGuard,
} from './translation-store';
import type { LibraryLease } from './library-scope';

/** Requests only register durable work or read it. There is no client translation execution. */
export function bookTranslationSession(
  lease: LibraryLease,
  book: Book,
  origin: string,
  language: string,
  guard: TranslationStoreGuard,
) {
  const revision = accountRevision();
  const identity = translationSource(book);
  const downloaded = new Map<number, number>();
  let activeEdition: string | null = null;
  function check() {
    const account = accountSnapshot();
    lease.assertCurrent();
    if (
      guard.signal.aborted ||
      !guard.isCurrent() ||
      accountRevision() !== revision ||
      account.loading ||
      account.busy ||
      account.origin !== origin
    )
      throw Object.assign(new Error('cancelled'), { name: 'AbortError' });
    if (
      lease.handle.kind === 'account' &&
      (lease.handle.userId !== account.session?.user.id || lease.handle.origin !== origin)
    )
      throw new Error('library_scope_changed');
  }
  async function request(
    method: 'GET' | 'POST',
    query: Record<string, string> = {},
    body?: unknown,
    requestKey?: string,
  ) {
    check();
    // Leaving the page must not cancel an already submitted ensure request.
    // GET cancellation only detaches this display; it never cancels server work.
    const scope = requestScope(origin, method === 'GET' ? guard.signal : undefined, 60000);
    try {
      const headers = await scope.headers();
      check();
      if (lease.handle.kind === 'account' && !headers.Authorization)
        throw new Error('library_scope_changed');
      const response = await serviceFetch(
        `${scope.origin}/api/translations${
          method === 'GET' ? `?${new URLSearchParams({ bookId: book.id, language, ...query })}` : ''
        }`,
        {
          method,
          signal: scope.signal,
          headers: {
            ...aiIdentityHeaders(headers),
            ...billingCountryHeaders(),
            ...(method === 'POST' ? { 'Idempotency-Key': requestKey || randomUUID() } : {}),
            Accept: 'application/json',
            Origin: scope.origin,
            ...(body ? { 'Content-Type': 'application/json' } : {}),
          },
          ...(body ? { body: JSON.stringify(body) } : {}),
        },
      );
      await scope.checkStatus(response.status);
      const text = await response.text();
      let value: unknown;
      try {
        value = JSON.parse(text);
      } catch (error) {
        throw new Error('invalid_translation_response', { cause: { error, text } });
      }
      scope.assertCurrent();
      if (response.status === 402 && body && typeof body === 'object' && 'action' in body && body.action === 'visible') {
        check();
        reportBillingFailure(response.status, value);
      }
      if (!response.ok)
        throw Object.assign(new Error('translation_unavailable', { cause: value }), {
          code: isGuestLimit(value) ? 'guest_limit' : undefined,
          status: response.status,
          requestId: response.headers.get('x-request-id'),
        });
      check();
      return value;
    } finally {
      scope.close();
    }
  }
  async function selected(raw: unknown): Promise<TranslationEdition | null> {
    const manifest = raw as TranslationManifest;
    if (
      !manifest ||
      !Array.isArray(manifest.editions) ||
      (manifest.selectedId !== null && typeof manifest.selectedId !== 'string')
    )
      throw new Error('invalid_translation_manifest', { cause: raw });
    const edition = manifest.editions.find((item) => item.id === manifest.selectedId);
    if (!edition) {
      if (manifest.selectedId !== null)
        throw new Error('invalid_translation_manifest', { cause: raw });
      return null;
    }
    if (
      edition.bookId !== book.id ||
      edition.language !== language ||
      edition.sourceHash !== (await identity).hash ||
      !Number.isSafeInteger(edition.createdAt) ||
      !Array.isArray(edition.chapters) ||
      !['active', 'error', 'ready'].includes(edition.state) ||
      !edition.progress ||
      !Number.isSafeInteger(edition.progress.completed) ||
      !Number.isSafeInteger(edition.progress.total) ||
      edition.progress.completed < 0 ||
      edition.progress.completed > edition.progress.total
    )
      throw new Error('invalid_translation_manifest', { cause: raw });
    check();
    if (activeEdition !== edition.id) {
      downloaded.clear();
      activeEdition = edition.id;
    }
    return edition;
  }
  async function saveChapterArtifact(
    editionId: string,
    createdAt: number,
    index: number,
    artifact: ChapterTranslation,
    expectedChapterHash: string,
  ) {
    const source = book.chapters[index];
    if (!source) throw new Error('translation_source_changed');
    const ids = new Set(source.paragraphs.map((paragraph) => paragraph.id));
    if (
      !artifact ||
      artifact.bookId !== book.id ||
      artifact.editionId !== editionId ||
      artifact.index !== index ||
      artifact.sourceHash !== expectedChapterHash ||
      !artifact.paragraphs ||
      typeof artifact.paragraphs !== 'object' ||
      Array.isArray(artifact.paragraphs) ||
      Object.keys(artifact.paragraphs).some((id) => !ids.has(id))
    )
      throw new Error('invalid_translation_chapter', { cause: artifact });
    const fingerprint = translationChapterFingerprint(source);
    const versions: SavedTranslationVersion[] = source.paragraphs
      .filter(
        (paragraph) => paragraph.text.trim() && Object.hasOwn(artifact.paragraphs, paragraph.id),
      )
      .map((paragraph) => {
        const text = artifact.paragraphs[paragraph.id];
        if (typeof text !== 'string' || !text.trim() || text.length > 100000)
          throw new Error('invalid_translation_chapter', { cause: artifact });
        return {
          version: 1,
          bookId: book.id,
          key: editionNoteKey(language, paragraph.id, editionId),
          language,
          paragraphId: paragraph.id,
          kind: 'published',
          chapterIndex: index,
          sourceScheme: TRANSLATION_SOURCE_SCHEME,
          sourceFingerprint: fingerprint,
          text,
          textHash: sha256(utf8(text)),
          createdAt,
        };
      });
    const db = await openLibraryDatabase(lease.handle);
    check();
    await db.withExclusiveTransactionAsync(async (tx) => {
      check();
      const row = await tx.getFirstAsync<{ body: string }>(
        "SELECT json_remove(body, '$.media', '$.references', '$.toc', '$.cover') AS body FROM books WHERE id = ?",
        [book.id],
      );
      if (!row) throw new Error('book_missing');
      const stored = JSON.parse(row.body) as Book;
      if (
        effectiveBookLanguage(stored) !== effectiveBookLanguage(book) ||
        !stored.chapters[index] ||
        translationChapterFingerprint(stored.chapters[index]) !== fingerprint
      )
        throw new Error('translation_source_changed');
      await ensureBookTranslationMigration(tx, book);
      // Preserve any already-stored immutable version for this edition so overlapping
      // fast-lane and background chapter syncs never conflict or stall downloads.
      const storedKeys = new Set(
        (
          await tx.getAllAsync<{ key: string }>(
            'SELECT key FROM translation_versions WHERE book_id = ? AND language = ?',
            [book.id, language],
          )
        ).map((item) => item.key),
      );
      const freshVersions = versions.filter((item) => !storedKeys.has(item.key));
      // Additive imports preserve every existing exact paragraph selection.
      await importTranslationVersions(
        tx,
        book,
        freshVersions,
        versions.map(({ bookId, language, paragraphId, key }) => ({
          bookId,
          language,
          paragraphId,
          key,
        })),
      );
      check();
    });
    if (versions.length) notifyTranslationStore(lease.handle, book.id);
    return artifact.paragraphs;
  }

  async function download(edition: TranslationEdition, currentChapter: number) {
    const sourceIdentity = await identity;
    check();
    // Show the open chapter first, then retain the rest for offline reading and exact notes.
    const chapters = [...edition.chapters].sort((a, b) =>
      a.index === currentChapter ? -1 : b.index === currentChapter ? 1 : a.index - b.index,
    );
    for (const progress of chapters) {
      check();
      const index = progress.index;
      const source = book.chapters[index];
      if (!source || progress.sourceHash !== sourceIdentity.chapters[index])
        throw new Error('translation_source_changed');
      const stamp = progress.completedChunks;
      if (
        downloaded.get(index) === stamp ||
        (!progress.completedChunks && progress.state !== 'ready')
      )
        continue;
      const raw = await request('GET', { editionId: edition.id, chapter: String(index) });
      await saveChapterArtifact(
        edition.id,
        edition.createdAt,
        index,
        raw as ChapterTranslation,
        sourceIdentity.chapters[index],
      );
      check();
      downloaded.set(index, stamp);
    }
  }

  async function translateVisible(chapter: number, paragraphIds: string[]) {
    if (!paragraphIds.length) return {};
    const sourceIdentity = await identity;
    check();
    const raw = await request(
      'POST',
      {},
      {
        book: translationBookSource(book),
        language,
        chapter,
        paragraphIds: paragraphIds.slice(0, 6),
        action: 'visible',
      },
    );
    const artifact = raw as ChapterTranslation;
    const saved = await saveChapterArtifact(
      artifact.editionId,
      Date.now(),
      chapter,
      artifact,
      sourceIdentity.chapters[chapter],
    );
    check();
    return saved;
  }

  let pending: { chapter: number; action: string; key: string } | undefined;
  return {
    async ensure(chapter: number, action: 'ensure' | 'retry' = 'ensure') {
      if (pending?.chapter !== chapter || pending.action !== action)
        pending = { chapter, action, key: randomUUID() };
      const raw = await request(
        'POST', {}, { book: translationBookSource(book), language, chapter, action }, pending.key,
      );
      const result = await selected(raw);
      pending = undefined;
      return result;
    },
    read: () => request('GET').then(selected),
    download,
    translateVisible,
  };
}
