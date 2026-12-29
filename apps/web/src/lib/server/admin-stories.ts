import 'server-only';
import { createHash, randomUUID } from 'node:crypto';
import { isDeepStrictEqual } from 'node:util';
import { z } from 'zod';
import { database } from '@/prisma/database';
import type { Prisma } from '@/prisma/generated/client';
import { publishedStory } from '@/fiction/stories';
import { isPublicCover } from '@/api-client/public-assets';
import { inspectBookImage, MAX_BOOK_IMAGE_BYTES } from '@/reading/book-media';
import { publicAssetUrl, putPublicAsset } from './public-assets';

const reserved = 'reader-continuation';
const languages = ['zh', 'en'] as const;
const hash = (bytes: Buffer | string) => createHash('sha256').update(bytes).digest('hex');
const text = z
  .string()
  .trim()
  .min(1)
  .refine((s) => !s.includes('\0'))
  .transform((s) => s.replace(/\r\n?/g, '\n'));
const definition = publishedStory.extend({
  title: text,
  genre: text,
  blurb: text,
  premise: text,
  characters: text,
  direction: text,
  opening: text,
  choices: z
    .array(text)
    .length(3)
    .refine((items) => new Set(items).size === 3),
});

export class StoryInputError extends Error {}

export async function listStories(db: Pick<Prisma.TransactionClient, 'story'> = database) {
  const rows = await db.story.findMany({
    where: { id: { not: reserved }, deletedAt: null },
    orderBy: [{ sort: 'asc' }, { id: 'asc' }],
    include: {
      revisions: {
        where: { published: true, language: { in: [...languages] } },
        orderBy: { language: 'asc' },
      },
    },
  });
  return rows.map(({ id, cover, published, sort, revisions }) => {
    const current = (language: string) => {
      const row = revisions.find((item) => item.language === language);
      return row ? publishedStory.parse(row.definition) : null;
    };
    const version = hash(JSON.stringify([id, cover, published, sort, revisions.map((r) => r.id)]));
    const url = cover && publicAssetUrl(cover);
    return {
      id,
      version,
      cover: isPublicCover(url, 'fiction') ? url : '',
      published,
      sort,
      zh: current('zh'),
      en: current('en'),
    };
  });
}

export type StoryItem = Awaited<ReturnType<typeof listStories>>[number];

async function upload(file: FormDataEntryValue | null) {
  if (!file || (file instanceof File && !file.name)) return;
  if (!(file instanceof File) || !file.size || file.size > MAX_BOOK_IMAGE_BYTES)
    throw new StoryInputError('cover');
  const bytes = Buffer.from(await file.arrayBuffer());
  const info = inspectBookImage(bytes);
  if (info?.mimeType !== 'image/jpeg' || info.width <= info.height)
    throw new StoryInputError('cover');
  const key = `fiction/${hash(bytes)}/cover.jpg`;
  await putPublicAsset(key, bytes, info.mimeType, 'public, max-age=31536000, immutable');
  return key;
}

export async function saveStory(form: FormData) {
  const existing = form.get('id');
  if (existing !== null && (typeof existing !== 'string' || !existing || existing === reserved))
    throw new StoryInputError('invalid');
  const id = existing ?? randomUUID();
  const sort = z
    .string()
    .trim()
    .min(1)
    .pipe(z.coerce.number<string>().int().nonnegative().max(2147483647))
    .parse(form.get('sort'));
  const published = z.enum(['yes', 'no']).parse(form.get('published')) === 'yes';
  const content = languages.map((language) => {
    const fields = Object.fromEntries(
      Object.keys(definition.shape).map((key) => [key, form.get(language + '.' + key)]),
    );
    const choices = form.getAll(language + '.choices');
    return { language, value: definition.parse({ ...fields, choices }) };
  });
  const cover = await upload(form.get('cover'));
  return database.$transaction(
    async (tx) => {
      const stories = await listStories(tx);
      const previous = stories.find((item) => item.id === id);
      if (existing && (!previous || previous.version !== form.get('version')))
        throw new StoryInputError('conflict');
      if (!cover && !previous?.cover) throw new StoryInputError('cover');
      if (
        published &&
        stories.some((item) => item.published && item.id !== id && item.sort === sort)
      ) {
        await tx.story.updateMany({
          where: {
            id: { notIn: [reserved, id] },
            deletedAt: null,
            published: true,
            sort: { gte: sort },
          },
          data: { sort: { increment: 1 } },
        });
      }
      if (existing)
        await tx.story.update({ where: { id, deletedAt: null }, data: { sort, published, cover } });
      else await tx.story.create({ data: { id, sort, published, cover: cover! } });
      for (const { language, value } of content) {
        if (isDeepStrictEqual(previous?.[language], value)) continue;
        await tx.storyRevision.updateMany({
          where: { storyId: id, language, published: true, story: { deletedAt: null } },
          data: { published: false },
        });
        await tx.storyRevision.create({
          data: { storyId: id, language, definition: value, published: true },
        });
      }
      // The revision trigger also runs when an editor saves an unlisted story.
      // Suppress only the chapter events just created in this transaction.
      if (!published)
        await tx.$executeRaw`
      UPDATE outreach_event SET processed = true
      WHERE kind = 'chapter' AND target_id = ${id} AND xmin = pg_current_xact_id()::xid`;
      return { id, stories: await listStories(tx) };
    },
    { isolationLevel: 'Serializable' },
  );
}
