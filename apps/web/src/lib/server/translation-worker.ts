import 'server-only';
import { reserve, digest, type Charge, type Usage } from './billing/charging';
import { BillingError } from './billing/config';
import { randomUUID } from 'node:crypto';
import type { Prisma } from '@/prisma/generated/client';
import { database } from '@/prisma/database';
import { serverAIConfig } from './ai-config';
import { logException } from '@/logger';
import { normalizeSavedTranslation } from './translation-jobs';
import { translateBatch, type TranslationPart } from './translation-provider';
import type { Book } from '../types';
import type { TranslationProfile } from '../translation-edition';

const LEASE_MS = 180000;
const FIRST_BATCH_CHARACTERS = 850;
const FIRST_BATCH_MAX_PARTS = 8;
const BATCH_CHARACTERS = 2200;
const BATCH_MAX_PARTS = 24;
const MAX_ATTEMPTS = 3;
const WORKER_SLOTS = Math.max(2, Math.min(16, Number(process.env.TRANSLATION_WORKER_SLOTS || 6)));
const PER_USER_SLOTS = 2;
type Checkpoint = { paragraphId: string; part: number; total: number; text: string };

function splitParagraph(text: string) {
  const parts: string[] = [];
  let rest = text;
  while (rest.length > BATCH_CHARACTERS) {
    const window = rest.slice(0, BATCH_CHARACTERS);
    let cut =
      Math.max(
        window.lastIndexOf('\n'),
        window.lastIndexOf('. '),
        window.lastIndexOf('。'),
        window.lastIndexOf('! '),
        window.lastIndexOf('? '),
      ) + 1;
    if (cut < BATCH_CHARACTERS / 2) {
      const space = window.lastIndexOf(' ');
      cut = space > BATCH_CHARACTERS / 2 ? space + 1 : BATCH_CHARACTERS - 1;
    }
    // Do not split a UTF-16 surrogate pair.
    if (/[\uD800-\uDBFF]/.test(rest[cut - 1])) cut--;
    parts.push(rest.slice(0, cut));
    rest = rest.slice(cut);
  }
  if (rest) parts.push(rest);
  return parts.length ? parts : [text];
}

function readCheckpoint(value: unknown): Checkpoint[] {
  if (!Array.isArray(value)) return [];
  return value.filter(
    (part): part is Checkpoint =>
      part &&
      typeof part === 'object' &&
      typeof part.paragraphId === 'string' &&
      Number.isInteger(part.part) &&
      Number.isInteger(part.total) &&
      typeof part.text === 'string',
  );
}

/** One bounded batch per lease keeps other books and new chapter priorities responsive. */
export async function runTranslationBatch() {
  const now = new Date();
  const available = { OR: [{ leaseUntil: null }, { leaseUntil: { lt: now } }] };
  const due = {
    state: { in: ['queued', 'running'] },
    OR: [{ retryAt: null }, { retryAt: { lte: now } }],
  };
  const token = randomUUID();
  const candidate = await database.$transaction(async (tx) => {
    // Bounded fair slots across all replicas; no single user can starve others.
    await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext('leafread.translation.worker.slots'))`;
    const activeLeases = await tx.translationEdition.findMany({
      where: { leaseUntil: { gt: now }, leaseToken: { not: null } },
      select: { userId: true },
    });
    if (activeLeases.length >= WORKER_SLOTS) return null;
    const perUser = new Map<string, number>();
    for (const row of activeLeases) perUser.set(row.userId, (perUser.get(row.userId) || 0) + 1);
    const saturatedUsers = [...perUser.entries()]
      .filter(([, count]) => count >= PER_USER_SLOTS)
      .map(([userId]) => userId);
    const job = await tx.translationEdition.findFirst({
      where: {
        state: 'active',
        ...available,
        ...(saturatedUsers.length ? { userId: { notIn: saturatedUsers } } : {}),
        chapters: { some: due },
      },
      orderBy: { updatedAt: 'asc' },
      select: { id: true },
    });
    if (!job) return null;
    const claimed = await tx.translationEdition.updateMany({
      where: { id: job.id, state: 'active', ...available },
      data: { leaseToken: token, leaseUntil: new Date(Date.now() + LEASE_MS) },
    });
    return claimed.count ? job : null;
  });
  if (!candidate) return false;
  // Keep the lease alive even for long generations. Never renew a different worker's lease.
  const heartbeat = setInterval(() => {
    void database.translationEdition
      .updateMany({
        where: { id: candidate.id, leaseToken: token },
        data: { leaseUntil: new Date(Date.now() + LEASE_MS) },
      })
      .catch((error) =>
        logException('translation.worker.heartbeat', error, { editionId: candidate.id }),
      );
  }, LEASE_MS / 3);
  heartbeat.unref();
  let chapterIndex: number | undefined;
  let charge: Charge | undefined, usage: Usage | undefined;
  let attempts = 0;
  const started = Date.now();
  try {
    const claimed = await database.$transaction(
      async (tx) => {
        const owned = await tx.translationEdition.updateMany({
          where: { id: candidate.id, leaseToken: token, leaseUntil: { gt: new Date() } },
          data: { leaseUntil: new Date(Date.now() + LEASE_MS) },
        });
        if (!owned.count)
          throw new Error('Translation worker lease expired before claiming a chapter');
        const edition = await tx.translationEdition.findUniqueOrThrow({
          where: { id: candidate.id },
        });
        await normalizeSavedTranslation(tx, edition);
        const chapter = await tx.translationChapter.findFirst({
          where: { editionId: edition.id, ...due },
          orderBy: [{ priority: 'desc' }, { chapterIndex: 'asc' }],
        });
        if (chapter)
          await tx.translationChapter.update({
            where: {
              editionId_chapterIndex: { editionId: edition.id, chapterIndex: chapter.chapterIndex },
            },
            data: { state: 'running' },
          });
        return { edition, chapter };
      },
      { timeout: 30000 },
    );
    const { edition, chapter } = claimed;
    if (!chapter) return true;
    chapterIndex = chapter.chapterIndex;
    attempts = chapter.attempts;
    const source = edition.source as unknown as Book;
    const original = source.chapters[chapterIndex];
    if (!original) throw new Error('Translation source chapter is missing');
    const paragraphs = Object.assign(Object.create(null), chapter.paragraphs || {}) as Record<
      string,
      string
    >;
    let checkpoint = readCheckpoint(chapter.checkpoint);
    const batch: TranslationPart[] = [];
    let characters = 0;
    // Fresh chapter: ship the first screen (~8 paragraphs / 850 chars) fast, then step up batch size.
    const isFirstScreen = chapter.completedChunks === 0 && checkpoint.length === 0;
    const charCap = isFirstScreen ? FIRST_BATCH_CHARACTERS : BATCH_CHARACTERS;
    const partCap = isFirstScreen ? FIRST_BATCH_MAX_PARTS : BATCH_MAX_PARTS;
    for (let paragraphIndex = 0; paragraphIndex < original.paragraphs.length; paragraphIndex++) {
      const paragraph = original.paragraphs[paragraphIndex];
      if (typeof paragraphs[paragraph.id] === 'string' && paragraphs[paragraph.id].trim()) continue;
      if (!paragraph.text.trim()) {
        paragraphs[paragraph.id] = paragraph.text;
        continue;
      }
      const pieces = splitParagraph(paragraph.text);
      for (let part = 0; part < pieces.length; part++) {
        if (
          checkpoint.some(
            (saved) =>
              saved.paragraphId === paragraph.id &&
              saved.part === part &&
              saved.total === pieces.length,
          )
        )
          continue;
        if (batch.length && (characters + pieces[part].length > charCap || batch.length >= partCap))
          break;
        batch.push({
          id: `${paragraphIndex}.${part}`,
          paragraphId: paragraph.id,
          part,
          total: pieces.length,
          text: pieces[part],
        });
        characters += pieces[part].length;
      }
      if (characters >= charCap || batch.length >= partCap || pieces.length > 1) break;
    }
    if (batch.length) {
      const stillOwned = await database.translationEdition.updateMany({
        where: { id: edition.id, leaseToken: token, leaseUntil: { gt: new Date() } },
        data: { leaseUntil: new Date(Date.now() + LEASE_MS) },
      });
      if (!stillOwned.count)
        throw new Error('Translation worker lease expired before provider request');
      const platform =
        chapter.platform === 'ios' || chapter.platform === 'android' ? chapter.platform : 'web';
      const config = await serverAIConfig(edition.userId, platform);
      // Credentials/endpoints always come from the platform; preserve this job's prose style.
      const profile = edition.profile as TranslationProfile;
      config.translationPrompt = profile.translationPrompt;
      charge = await reserve({
        user: edition.userId,
        action: 'reading.translate',
        platform,
        billing: config.billing,
        model: config.model,
        key:
          'batch:' +
          digest(
            JSON.stringify([edition.id, chapterIndex, batch.map((b) => [b.paragraphId, b.part])]),
          ),
        characters,
      });
      const response = await translateBatch(
        config,
        {
          editionId: edition.id,
          bookId: edition.bookId,
          title: source.title,
          chapter: chapterIndex,
          chapterTitle: original.title,
          sourceLanguage: source.language,
          language: edition.targetLanguage,
        },
        batch,
      );
      const translated = response.result;
      usage = response.usage;
      checkpoint.push(
        ...batch.map((part) => ({
          paragraphId: part.paragraphId,
          part: part.part,
          total: part.total,
          text: translated.get(part.id)!,
        })),
      );
    }
    for (const paragraph of original.paragraphs) {
      const pieces = checkpoint
        .filter((part) => part.paragraphId === paragraph.id)
        .sort((a, b) => a.part - b.part);
      if (
        pieces.length &&
        pieces.length === pieces[0].total &&
        pieces.every((part, index) => part.part === index && part.total === pieces.length)
      ) {
        paragraphs[paragraph.id] = pieces.map((part) => part.text).join('\n');
        checkpoint = checkpoint.filter((part) => part.paragraphId !== paragraph.id);
      }
    }
    let completed = 0;
    await database.$transaction(async (tx) => {
      // Taking the edition row lock fences publication against concurrent visible-lane writes and replacement workers.
      const owned = await tx.translationEdition.updateMany({
        where: { id: edition.id, leaseToken: token, leaseUntil: { gt: new Date() } },
        data: { leaseUntil: new Date(Date.now() + LEASE_MS) },
      });
      if (!owned.count)
        throw new Error('Translation worker lease expired before checkpoint publication');
      const fresh = await tx.translationChapter.findUniqueOrThrow({
        where: { editionId_chapterIndex: { editionId: edition.id, chapterIndex: chapterIndex! } },
      });
      // Never overwrite an already-published paragraph (e.g. from translateVisibleParagraphs);
      // published paragraph text within an edition is immutable.
      const merged = Object.assign(Object.create(null), fresh.paragraphs || {}) as Record<
        string,
        string
      >;
      const billable = batch.filter((part) => !merged[part.paragraphId]?.trim());
      await charge?.finish(billable.length > 0, usage, undefined, tx, {
        characters: billable.reduce((n, x) => n + Array.from(x.text).length, 0),
      });
      for (const paragraph of original.paragraphs) {
        const candidate = paragraphs[paragraph.id];
        if (typeof candidate !== 'string') continue;
        if (!paragraph.text.trim()) {
          if (merged[paragraph.id] === undefined) merged[paragraph.id] = candidate;
        } else if (!merged[paragraph.id]?.trim() && candidate.trim()) {
          merged[paragraph.id] = candidate;
        }
      }
      const remainingCheckpoint = checkpoint.filter((part) => !merged[part.paragraphId]?.trim());
      completed = original.paragraphs.filter(
        (paragraph) =>
          Object.hasOwn(merged, paragraph.id) &&
          typeof merged[paragraph.id] === 'string' &&
          (!paragraph.text.trim() || merged[paragraph.id].trim()),
      ).length;
      const ready = completed === original.paragraphs.length;
      await tx.translationChapter.update({
        where: { editionId_chapterIndex: { editionId: edition.id, chapterIndex: chapterIndex! } },
        data: {
          paragraphs: merged as Prisma.InputJsonValue,
          checkpoint: remainingCheckpoint,
          completedChunks: completed,
          totalChunks: original.paragraphs.length,
          state: ready ? 'ready' : 'queued',
          attempts: 0,
          retryAt: null,
          error: null,
        },
      });
      const unfinished = await tx.translationChapter.findMany({
        where: { editionId: edition.id, state: { not: 'ready' } },
        select: { state: true },
      });
      const hasActive = unfinished.some(
        (item) => item.state === 'queued' || item.state === 'running',
      );
      const hasError = unfinished.some((item) => item.state === 'error');
      await tx.translationEdition.update({
        where: { id: edition.id },
        data: {
          state: hasActive ? 'active' : hasError ? 'error' : 'ready',
          error: !hasActive && hasError ? '部分内容翻译失败，请重试。' : null,
          leaseToken: null,
          leaseUntil: null,
        },
      });
    });
    console.info(
      JSON.stringify({
        event: 'translation.checkpoint.saved',
        editionId: edition.id,
        bookId: edition.bookId,
        title: source.title,
        chapter: chapterIndex,
        completed,
        total: original.paragraphs.length,
        durationMs: Date.now() - started,
      }),
    );
  } catch (error) {
    await charge?.cancel();
    if (error instanceof BillingError && error.status === 402) attempts = MAX_ATTEMPTS - 1;
    logException('translation.worker.batch', error, {
      editionId: candidate.id,
      chapter: chapterIndex,
      attempts: attempts + 1,
      durationMs: Date.now() - started,
    });
    await database.$transaction(async (tx) => {
      const owned = await tx.translationEdition.updateMany({
        where: { id: candidate.id, leaseToken: token, leaseUntil: { gt: new Date() } },
        data: { leaseUntil: new Date(Date.now() + LEASE_MS) },
      });
      if (!owned.count) return;
      if (chapterIndex !== undefined)
        await tx.translationChapter.update({
          where: { editionId_chapterIndex: { editionId: candidate.id, chapterIndex } },
          data: {
            state: attempts + 1 >= MAX_ATTEMPTS ? 'error' : 'queued',
            attempts: attempts + 1,
            retryAt:
              attempts + 1 >= MAX_ATTEMPTS ? null : new Date(Date.now() + 5000 * 4 ** attempts),
            error: error instanceof BillingError ? error.code : '这部分译文暂时无法生成。',
          },
        });
      const remaining = await tx.translationChapter.findMany({
        where: { editionId: candidate.id, state: { not: 'ready' } },
        select: { state: true },
      });
      const hasActive = remaining.some((c) => c.state === 'queued' || c.state === 'running');
      const hasError = remaining.some((c) => c.state === 'error');
      await tx.translationEdition.update({
        where: { id: candidate.id },
        data: {
          state: hasActive ? 'active' : hasError ? 'error' : 'ready',
          error: !hasActive && hasError ? '部分内容翻译失败，请重试。' : null,
          leaseToken: null,
          leaseUntil: null,
        },
      });
    });
  } finally {
    clearInterval(heartbeat);
    await database.translationEdition.updateMany({
      where: { id: candidate.id, leaseToken: token },
      data: { leaseToken: null, leaseUntil: null },
    });
  }
  return true;
}

const shared = globalThis as unknown as { translationWorkerStarted?: boolean };
export function startTranslationWorker() {
  if (shared.translationWorkerStarted || !process.env.DATABASE_URL) return;
  shared.translationWorkerStarted = true;
  // The database enforces global and per-user limits across processes.
  const loop = async () => {
    let found = false;
    try {
      found = await runTranslationBatch();
    } catch (error) {
      logException('translation.worker.queue', error);
    }
    setTimeout(loop, found ? 100 : 1500).unref();
  };
  for (let slot = 0; slot < 2; slot++) setTimeout(loop, 1000 + slot * 100).unref();
}
