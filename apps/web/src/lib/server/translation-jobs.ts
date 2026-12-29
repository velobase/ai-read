import { TRANSLATION_SOURCE_SCHEME, translationChapterFingerprint } from '@/reading';
import 'server-only';
import type { Platform } from '@/api-client/billing';
import { assertGuestAllowance, reserve, digest } from './billing/charging';
import { randomUUID } from 'node:crypto';
import { Prisma } from '@/prisma/generated/client';
import { translationBookSource } from '../translation-edition';
import { serverAIConfig } from './ai-config';
import { database } from '@/prisma/database';
import { productionInstallationId } from '@/logger';
import { translateBatch, type TranslationPart } from './translation-provider';
import { effectiveBookLanguage } from '@/reading';
import type { Book } from '../types';
import {
  translationSource,
  type TranslationEdition,
  type TranslationManifest,
  type TranslationProfile,
  type ChapterState,
  type ChapterTranslation,
} from '../translation-edition';

export class TranslationRequestError extends Error {
  constructor(
    public code: string,
    message: string,
    public status = 400,
  ) {
    super(message);
    this.name = 'TranslationRequestError';
  }
}

export function translationChapterUnit(editionId: string, index: number) {
  return `chapter:${editionId}:${index}`;
}

const guestBlocks = ['guest_limit', 'login_required'];

/** Update the public status under the edition lock, keeping guest errors actionable. */
export async function updateTranslationState(
  tx: Prisma.TransactionClient,
  editionId: string,
  releaseLease = false,
) {
  const pending = await tx.translationChapter.findMany({
    where: { editionId, state: { in: ['queued', 'running', 'error'] } },
    select: { state: true, error: true },
  });
  const active = pending.some((c) => c.state !== 'error');
  const failed = !active && pending.length > 0;
  const blocked = pending.find((c) => c.error && guestBlocks.includes(c.error));
  await tx.translationEdition.update({
    where: { id: editionId },
    data: {
      state: active ? 'active' : failed ? 'error' : 'ready',
      error: failed ? blocked?.error || '部分内容翻译失败，请重试。' : null,
      ...(releaseLease ? { leaseToken: null, leaseUntil: null } : {}),
    },
  });
}

type SourceIdentity = { hash: string; chapters: string[]; chapterFingerprints: string[] };
const sourceIdentities = new Map<string, SourceIdentity>();
async function translationSourceIdentity(userId: string, editionId: string, sourceHash: string) {
  const key = JSON.stringify([userId, editionId, sourceHash]);
  const cached = sourceIdentities.get(key);
  if (cached) {
    sourceIdentities.delete(key);
    sourceIdentities.set(key, cached);
    return cached;
  }
  // Edition sources are immutable. Ownership is checked on every manifest/chapter read;
  // keep only bounded hashes between reads, never book content or provider credentials.
  const row = await database.translationEdition.findFirst({
    where: { id: editionId, userId, sourceHash },
    select: { source: true },
  });
  if (!row) return;
  const source = row.source as unknown as Book;
  const identity = await translationSource(source);
  if (identity.hash !== sourceHash) return;
  const value = {
    ...identity,
    chapterFingerprints: source.chapters.map(translationChapterFingerprint),
  };
  sourceIdentities.set(key, value);
  while (sourceIdentities.size > 16) sourceIdentities.delete(sourceIdentities.keys().next().value!);
  return value;
}

export async function readTranslationChapter(
  userId: string,
  bookId: string,
  language: string,
  editionId: string,
  index: number,
): Promise<ChapterTranslation> {
  const chapter = await database.translationChapter.findFirst({
    where: {
      editionId,
      chapterIndex: index,
      edition: { userId, bookId, targetLanguage: language },
    },
    include: { edition: { select: { sourceHash: true } } },
  });
  if (!chapter)
    throw new TranslationRequestError(
      'translation_chapter_not_ready',
      '这段已保存译文暂时不可用。',
      404,
    );
  const source = await translationSourceIdentity(userId, editionId, chapter.edition.sourceHash);
  if (!source || source.chapters[index] !== chapter.sourceHash)
    throw new TranslationRequestError(
      'translation_source_changed',
      '这段已保存译文与当前原文不匹配。',
      409,
    );
  return {
    editionId,
    bookId,
    index,
    sourceHash: chapter.sourceHash,
    sourceScheme: TRANSLATION_SOURCE_SCHEME,
    sourceFingerprint: source.chapterFingerprints[index],
    paragraphs: (chapter.paragraphs || {}) as Record<string, string>,
  };
}

export async function translationManifest(
  userId: string,
  bookId: string,
  language: string,
): Promise<TranslationManifest> {
  const rows = await database.translationEdition.findMany({
    where: { userId, bookId, targetLanguage: language },
    orderBy: { createdAt: 'desc' },
    select: {
      id: true,
      sourceHash: true,
      profile: true,
      state: true,
      error: true,
      createdAt: true,
      chapters: {
        orderBy: { chapterIndex: 'asc' },
        select: {
          chapterIndex: true,
          sourceHash: true,
          state: true,
          completedChunks: true,
          totalChunks: true,
          error: true,
          attempts: true,
          retryAt: true,
        },
      },
    },
  });
  const selection = await database.translationSelection.findUnique({
    where: { userId_bookId_targetLanguage: { userId, bookId, targetLanguage: language } },
  });
  const sources = await Promise.all(
    rows.map((row) => translationSourceIdentity(userId, row.id, row.sourceHash)),
  );
  // Only attach portable proof after the original artifact's legacy identity
  // matches the stored source. Computing a new hash alone proves no provenance.
  return {
    selectedId: rows.some((r) => r.id === selection?.editionId) ? selection!.editionId : null,
    editions: rows.map((row, index): TranslationEdition => {
      const source = sources[index];
      return {
        id: row.id,
        bookId,
        language,
        sourceHash: row.sourceHash,
        // Canonical SHA includes the effective source language. The stored source
        // cannot prove the book's original import-language portable fingerprint.
        profile: row.profile as TranslationProfile,
        state: row.state as TranslationEdition['state'],
        error: row.error || undefined,
        createdAt: row.createdAt.getTime(),
        progress: {
          completed: row.chapters.reduce((sum, chapter) => sum + chapter.completedChunks, 0),
          total: row.chapters.reduce((sum, chapter) => sum + chapter.totalChunks, 0),
        },
        chapters: row.chapters.map((c) => ({
          index: c.chapterIndex,
          sourceHash: c.sourceHash,
          ...(source?.chapters[c.chapterIndex] === c.sourceHash
            ? {
                sourceScheme: TRANSLATION_SOURCE_SCHEME,
                sourceFingerprint: source.chapterFingerprints[c.chapterIndex],
              }
            : {}),
          state: c.state as ChapterState,
          completedChunks: c.completedChunks,
          totalChunks: c.totalChunks,
          error: c.error || undefined,
          attempts: c.attempts,
          retryAt: c.retryAt?.getTime(),
        })),
      };
    }),
  };
}

/**
 * For published public bookstore editions ONLY (verified via CatalogEdition), hydrate
 * already-completed chapters from another matching edition with identical source & prompt.
 * Private user-imported books are never shared across accounts.
 */
async function hydrateSharedCatalogWindow(
  tx: Prisma.TransactionClient,
  params: {
    editionId: string;
    bookId: string;
    targetLanguage: string;
    sourceHash: string;
    translationPrompt: string;
    chapterIndices: number[];
    chapterHashes: string[];
  },
) {
  const isPublicCatalog = await tx.catalogEdition.findFirst({
    where: { id: params.bookId, state: 'ready' },
    select: { id: true },
  });
  if (!isPublicCatalog) return;

  const existing = await tx.translationChapter.findMany({
    where: { editionId: params.editionId, chapterIndex: { in: params.chapterIndices } },
    select: { chapterIndex: true, state: true },
  });
  const needed = existing.filter((c) => c.state !== 'ready').map((c) => c.chapterIndex);
  if (!needed.length) return;

  const donors = await tx.translationChapter.findMany({
    where: {
      editionId: { not: params.editionId },
      chapterIndex: { in: needed },
      state: 'ready',
      edition: {
        accountId: { not: null },
        bookId: params.bookId,
        targetLanguage: params.targetLanguage,
        sourceHash: params.sourceHash,
      },
    },
    orderBy: { updatedAt: 'desc' },
    include: { edition: { select: { profile: true } } },
  });

  const bestByChapter = new Map<number, (typeof donors)[number]>();
  for (const donor of donors) {
    if (bestByChapter.has(donor.chapterIndex)) continue;
    if (donor.sourceHash !== params.chapterHashes[donor.chapterIndex]) continue;
    const donorProfile = donor.edition.profile as Record<string, unknown> | null;
    if (donorProfile?.translationPrompt !== params.translationPrompt) continue;
    bestByChapter.set(donor.chapterIndex, donor);
  }

  for (const [chapterIndex, donor] of bestByChapter) {
    await tx.translationChapter.update({
      where: { editionId_chapterIndex: { editionId: params.editionId, chapterIndex } },
      data: {
        paragraphs: (donor.paragraphs || {}) as Prisma.InputJsonValue,
        checkpoint: [],
        completedChunks: donor.completedChunks,
        totalChunks: donor.totalChunks,
        state: 'ready',
        attempts: 0,
        retryAt: null,
        error: null,
      },
    });
  }
}

/** A client may enqueue or reprioritize work; its connection never owns that work. */
export async function ensureTranslation(
  userId: string,
  input: { book: Book; language: string; chapter: number; action?: 'ensure' | 'retry' },
  platform: Platform,
): Promise<TranslationManifest> {
  if (
    typeof input.language !== 'string' ||
    !input.language.trim() ||
    input.language.length > 80 ||
    !Number.isInteger(input.chapter) ||
    input.chapter < 0 ||
    (input.action !== undefined && input.action !== 'ensure' && input.action !== 'retry')
  )
    throw new TranslationRequestError('translation_request_invalid', '翻译请求格式不正确。');
  let source: Book;
  try {
    source = translationBookSource(input.book);
  } catch (cause) {
    const error = new TranslationRequestError(
      'translation_book_invalid',
      cause instanceof Error ? cause.message : '书籍格式不正确。',
    );
    error.cause = cause;
    throw error;
  }
  if (input.chapter >= source.chapters.length)
    throw new TranslationRequestError('translation_request_invalid', '章节不存在。');
  const language = input.language.trim();
  const identity = await translationSource(source);
  const config = await serverAIConfig(userId, platform);
  const profile = {
    baseUrl: config.baseUrl,
    model: config.model,
    translationPrompt: config.translationPrompt,
    progressUnit: 'paragraph',
  };
  // A guest chooses each chapter that can count towards the daily allowance.
  const guest = userId.startsWith('guest:');
  const installationId = guest ? null : productionInstallationId(platform);
  const prefetch = !guest && input.chapter + 1 < source.chapters.length;
  const windowIndices = [input.chapter];
  if (prefetch) windowIndices.push(input.chapter + 1);
  await database.$transaction(
    async (tx) => {
      // Serializes creation across replicas without replacing or deleting saved editions.
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${JSON.stringify([userId, source.id, language])}))`;
      const selection = await tx.translationSelection.findUnique({
        where: {
          userId_bookId_targetLanguage: { userId, bookId: source.id, targetLanguage: language },
        },
      });
      const candidates = await tx.translationEdition.findMany({
        where: { userId, bookId: source.id, targetLanguage: language, sourceHash: identity.hash },
        orderBy: { createdAt: 'desc' },
        include: { chapters: true },
      });
      let edition = candidates.find((item) => item.id === selection?.editionId) || candidates[0];
      if (edition) {
        await tx.$queryRaw`SELECT id FROM "TranslationEdition" WHERE id = ${edition.id} FOR UPDATE`;
        edition = await tx.translationEdition.findUniqueOrThrow({
          where: { id: edition.id },
          include: { chapters: true },
        });
        if (!edition.leaseUntil || edition.leaseUntil.getTime() <= Date.now()) {
          await normalizeSavedTranslation(tx, edition);
          edition = await tx.translationEdition.findUniqueOrThrow({
            where: { id: edition.id },
            include: { chapters: true },
          });
        }
      }
      const editionId = edition?.id ?? randomUUID();
      const current = edition?.chapters.find((chapter) => chapter.chapterIndex === input.chapter);
      if (guest && current?.state !== 'ready') {
        await assertGuestAllowance(
          tx,
          userId,
          translationChapterUnit(editionId, input.chapter),
          config.billing,
          platform,
        );
      }
      if (!edition) {
        edition = await tx.translationEdition.create({
          data: {
            id: editionId,
            userId,
            bookId: source.id,
            targetLanguage: language,
            sourceHash: identity.hash,
            source: source as unknown as Prisma.InputJsonValue,
            profile,
            state: 'active',
            chapters: {
              create: source.chapters.map((chapter, index) => ({
                chapterIndex: index,
                platform,
                productionInstallationId: installationId,
                sourceHash: identity.chapters[index],
                state: windowIndices.includes(index) ? 'queued' : 'missing',
                totalChunks: chapter.paragraphs.length,
                paragraphs: {},
                priority:
                  index === input.chapter ? 2 : prefetch && index === input.chapter + 1 ? 1 : 0,
              })),
            },
          },
          include: { chapters: true },
        });
      }
      if (!guest) {
        await hydrateSharedCatalogWindow(tx, {
          editionId: edition.id,
          bookId: source.id,
          targetLanguage: language,
          sourceHash: identity.hash,
          translationPrompt:
            ((edition.profile as Record<string, unknown> | null)?.translationPrompt as string) ||
            profile.translationPrompt,
          chapterIndices: windowIndices,
          chapterHashes: identity.chapters,
        });
      }
      // A fresh allowance check lets the same chapter resume on a later day.
      if (
        input.action === 'retry' ||
        (guest && current?.error && guestBlocks.includes(current.error))
      ) {
        await tx.translationChapter.updateMany({
          where: {
            editionId: edition.id,
            chapterIndex: { in: windowIndices },
            state: 'error',
          },
          data: {
            state: 'queued',
            platform,
            productionInstallationId: installationId,
            attempts: 0,
            retryAt: null,
            error: null,
          },
        });
      }
      // Keep unread chapters outside this window 'missing'.
      await tx.translationChapter.updateMany({
        where: {
          editionId: edition.id,
          chapterIndex: { in: windowIndices },
          state: 'missing',
        },
        data: {
          state: 'queued',
          platform,
          productionInstallationId: installationId,
          attempts: 0,
          retryAt: null,
          error: null,
        },
      });
      // Priority affects the next claim only; it never touches a running request/lease.
      await tx.translationChapter.updateMany({
        where: { editionId: edition.id, state: 'queued' },
        data: { priority: 0 },
      });
      await tx.translationChapter.updateMany({
        where: { editionId: edition.id, chapterIndex: input.chapter, state: 'queued' },
        data: { priority: 2 },
      });
      if (prefetch) {
        await tx.translationChapter.updateMany({
          where: { editionId: edition.id, chapterIndex: input.chapter + 1, state: 'queued' },
          data: { priority: 1 },
        });
      }
      await updateTranslationState(tx, edition.id);
      await tx.translationSelection.upsert({
        where: {
          userId_bookId_targetLanguage: { userId, bookId: source.id, targetLanguage: language },
        },
        create: { userId, bookId: source.id, targetLanguage: language, editionId: edition.id },
        update: { editionId: edition.id },
      });
    },
    { timeout: 30000 },
  );
  return translationManifest(userId, source.id, language);
}

/** Recount saved business data once in paragraph units; never discard existing translations. */
export async function normalizeSavedTranslation(
  tx: Prisma.TransactionClient,
  edition: { id: string; source: unknown; profile: unknown; state: string },
) {
  const profile = edition.profile as Record<string, Prisma.InputJsonValue>;
  if (profile.progressUnit === 'paragraph') return;
  const source = edition.source as Book;
  const chapters = await tx.translationChapter.findMany({ where: { editionId: edition.id } });
  let complete = true;
  let allFailed = true;
  for (const chapter of chapters) {
    const original = source.chapters[chapter.chapterIndex];
    const saved = (chapter.paragraphs || {}) as Record<string, string>;
    const completed = original.paragraphs.filter(
      (paragraph) =>
        Object.hasOwn(saved, paragraph.id) &&
        typeof saved[paragraph.id] === 'string' &&
        (!paragraph.text.trim() || saved[paragraph.id].trim()),
    ).length;
    const ready = completed === original.paragraphs.length;
    complete &&= ready;
    if (!ready && chapter.state !== 'error') allFailed = false;
    await tx.translationChapter.update({
      where: {
        editionId_chapterIndex: { editionId: edition.id, chapterIndex: chapter.chapterIndex },
      },
      data: {
        totalChunks: original.paragraphs.length,
        completedChunks: completed,
        state: ready
          ? 'ready'
          : chapter.state === 'error'
            ? 'error'
            : chapter.state === 'missing'
              ? 'missing'
              : 'queued',
      },
    });
  }
  await tx.translationEdition.update({
    where: { id: edition.id },
    data: {
      profile: { ...profile, progressUnit: 'paragraph' },
      state: complete ? 'ready' : allFailed ? 'error' : 'active',
      error: allFailed && !complete ? '部分内容翻译失败，请重试。' : null,
    },
  });
}

const VISIBLE_MAX_PARAGRAPHS = 6;
const VISIBLE_MAX_CHARS = 3200;

/**
 * Translates up to a few currently visible paragraphs immediately and writes them into
 * the same durable TranslationChapter table used by the background worker.
 */
export async function translateVisibleParagraphs(
  userId: string,
  input: { book: Book; language: string; chapter: number; paragraphIds: string[] },
  platform: Platform,
): Promise<ChapterTranslation> {
  if (
    !Array.isArray(input.paragraphIds) ||
    !input.paragraphIds.length ||
    input.paragraphIds.length > VISIBLE_MAX_PARAGRAPHS ||
    input.paragraphIds.some((id) => typeof id !== 'string' || !id || id.length > 200)
  )
    throw new TranslationRequestError('translation_request_invalid', '翻译段落参数不正确。');

  const manifest = await ensureTranslation(
    userId,
    {
      book: input.book,
      language: input.language,
      chapter: input.chapter,
      action: 'ensure',
    },
    platform,
  );
  const editionId = manifest.selectedId;
  if (!editionId)
    throw new TranslationRequestError('translation_start_failed', '翻译任务暂不可用。', 503);

  const source = translationBookSource(input.book);
  const chapterSource = source.chapters[input.chapter];
  if (!chapterSource)
    throw new TranslationRequestError('translation_request_invalid', '章节不存在。');

  const row = await database.translationChapter.findFirst({
    where: {
      editionId,
      chapterIndex: input.chapter,
      edition: { userId, bookId: source.id, targetLanguage: input.language.trim() },
    },
    include: { edition: { select: { sourceHash: true, targetLanguage: true } } },
  });
  if (!row)
    throw new TranslationRequestError('translation_chapter_not_ready', '翻译章节暂不可用。', 404);

  const saved = { ...((row.paragraphs || {}) as Record<string, string>) };
  const requestedSet = new Set(input.paragraphIds);
  const missing: TranslationPart[] = [];
  let charBudget = 0;

  for (const p of chapterSource.paragraphs) {
    if (!requestedSet.has(p.id)) continue;
    const text = p.text;
    if (!text.trim()) {
      saved[p.id] = text;
      continue;
    }
    if (typeof saved[p.id] === 'string' && saved[p.id].trim()) continue;
    // Skip very long paragraphs here and let the checkpointed background worker handle them.
    if (text.length > VISIBLE_MAX_CHARS) continue;
    if (missing.length && charBudget + text.length > VISIBLE_MAX_CHARS) break;
    missing.push({ id: p.id, paragraphId: p.id, part: 0, total: 1, text });
    charBudget += text.length;
  }

  if (missing.length) {
    const config = await serverAIConfig(userId, platform);
    const charge = await reserve({
      user: userId,
      platform,
      billing: config.billing,
      action: 'reading.translate',
      guestUnit: translationChapterUnit(editionId, input.chapter),
      model: config.model,
      key:
        'visible:' +
        digest(JSON.stringify([editionId, input.chapter, missing.map((p) => p.paragraphId)])),
      characters: charBudget,
    });
    try {
      const { result: translated, usage } = await translateBatch(
        config,
        {
          editionId,
          bookId: source.id,
          title: source.title,
          chapter: input.chapter,
          chapterTitle: chapterSource.title,
          sourceLanguage: effectiveBookLanguage(source),
          language: row.edition.targetLanguage,
        },
        missing,
      );
      await database.$transaction(
        async (tx) => {
          await tx.$queryRaw`SELECT id FROM "TranslationEdition" WHERE id = ${editionId} FOR UPDATE`;
          const fresh = await tx.translationChapter.findUniqueOrThrow({
            where: { editionId_chapterIndex: { editionId, chapterIndex: input.chapter } },
          });
          const merged: Record<string, string> = {
            ...((fresh.paragraphs || {}) as Record<string, string>),
          };
          const billable = missing.filter((part) => !merged[part.paragraphId]?.trim());
          await charge?.finish(billable.length > 0, usage, undefined, tx, {
            characters: billable.reduce((n, x) => n + Array.from(x.text).length, 0),
          });
          for (const [id, text] of translated) {
            if (!merged[id]?.trim()) merged[id] = text;
          }
          for (const p of chapterSource.paragraphs) {
            if (requestedSet.has(p.id) && !p.text.trim() && merged[p.id] === undefined) {
              merged[p.id] = p.text;
            }
          }
          const completed = chapterSource.paragraphs.filter(
            (p) =>
              Object.hasOwn(merged, p.id) &&
              typeof merged[p.id] === 'string' &&
              (!p.text.trim() || merged[p.id].trim()),
          ).length;
          const ready = completed === chapterSource.paragraphs.length;
          await tx.translationChapter.update({
            where: { editionId_chapterIndex: { editionId, chapterIndex: input.chapter } },
            data: {
              paragraphs: merged,
              completedChunks: completed,
              totalChunks: chapterSource.paragraphs.length,
              ...(ready ? { state: 'ready', error: null } : {}),
            },
          });
          if (ready) await updateTranslationState(tx, editionId);
        },
        { timeout: 30000 },
      );
    } catch (error) {
      await charge?.cancel();
      throw error;
    }
  }

  return readTranslationChapter(userId, source.id, input.language.trim(), editionId, input.chapter);
}
