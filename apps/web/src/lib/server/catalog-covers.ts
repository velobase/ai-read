import 'server-only';
import { database } from '@/prisma/database';
import type { CatalogAsset, Prisma } from '@/prisma/generated/client';
import { logException } from '@/logger';
import { readCatalogAsset } from './catalog-storage';
import { deletePublicAsset, publicAssetUrl, putPublicAsset } from './public-assets';

type Tx = Prisma.TransactionClient;
const extension = new Map([
  ['image/jpeg', 'jpg'],
  ['image/png', 'png'],
  ['image/webp', 'webp'],
]);

function coverKey(asset: CatalogAsset) {
  const ext = extension.get(asset.mime);
  if (
    asset.kind !== 'cover' ||
    !ext ||
    !/^[a-zA-Z0-9_-]+$/.test(asset.editionId) ||
    !/^[a-f0-9]{64}$/.test(asset.sha256)
  )
    throw new Error('Invalid catalog cover metadata');
  return `catalog/${asset.editionId}/${asset.sha256}.${ext}`;
}

export function catalogCoverUrl(asset: CatalogAsset) {
  return publicAssetUrl(coverKey(asset));
}

async function uploadCover(asset: CatalogAsset) {
  const key = coverKey(asset);
  const bytes = await readCatalogAsset(asset);
  await putPublicAsset(key, bytes, asset.mime, 'public, max-age=60, must-revalidate');
}

// Serialize publication, withdrawal and repair by book, including a book with no publication yet.
function withBook<T>(bookId: string, work: (tx: Tx, current: CatalogAsset | null) => Promise<T>) {
  return database.$transaction(
    async (tx) => {
      await tx.$queryRaw`SELECT id FROM "CatalogBook" WHERE id=${bookId} FOR UPDATE`;
      const current = await tx.catalogAsset.findFirst({
        where: { kind: 'cover', edition: { bookId, publication: { is: { bookId } } } },
      });
      return work(tx, current);
    },
    { timeout: 60000 },
  );
}

async function setPublication(bookId: string, editionId: string | null) {
  let uploaded: CatalogAsset | undefined;
  let removed: CatalogAsset | undefined;
  try {
    return await withBook(bookId, async (tx, current) => {
      let next: CatalogAsset | undefined;
      if (editionId !== null) {
        const edition = await tx.catalogEdition.findFirst({
          where: { id: editionId, bookId, state: 'ready', assets: { some: { kind: 'bundle' } } },
          select: { assets: { where: { kind: 'cover' } } },
        });
        if (!edition)
          throw new Error('Finish parsing and preview a ready edition before publishing');
        next = edition.assets[0];
        await tx.catalogPublication.upsert({
          where: { bookId },
          create: { bookId, editionId },
          update: { editionId, publishedAt: new Date() },
        });
      } else {
        await tx.catalogPublication.deleteMany({ where: { bookId } });
      }
      // The catalog must not advertise a new cover before its upload succeeds.
      if (next) {
        uploaded = next;
        await uploadCover(next);
      }
      if (current && current.id !== next?.id) {
        removed = current;
        await deletePublicAsset(coverKey(current));
      }
    });
  } catch (error) {
    if (!removed && !uploaded) throw error;
    // Storage mutations are not part of the PostgreSQL transaction. Recheck the
    // committed state under the same lock before undoing a partial operation.
    const put = uploaded;
    const deleted = removed;
    try {
      await withBook(bookId, async (_tx, current) => {
        // A failure cleaning up the new object must not prevent restoring the old one.
        const repairs: Promise<void>[] = [];
        if (put && put.id !== current?.id) repairs.push(deletePublicAsset(coverKey(put)));
        if (deleted && deleted.id === current?.id) repairs.push(uploadCover(deleted));
        for (const result of await Promise.allSettled(repairs)) {
          if (result.status === 'rejected')
            logException('catalog.cover.repair', result.reason, { bookId, editionId });
        }
      });
    } catch (repairError) {
      logException('catalog.cover.repair', repairError, { bookId, editionId });
    }
    throw new Error(
      'Unable to sync catalog cover. Check the R2 and catalog storage configuration.',
      {
        cause: error,
      },
    );
  }
}

export function publishCatalogBook(bookId: string, editionId: string) {
  return setPublication(bookId, editionId);
}

export function unpublishCatalogBook(bookId: string) {
  return setPublication(bookId, null);
}

// Re-running a sync restores the published object from the private source.
// An explicit prune can clean up after a process died between R2 and a DB commit.
export function syncCatalogCover(bookId: string, prune: boolean) {
  return withBook(bookId, async (tx, current) => {
    if (current) await uploadCover(current);
    if (prune) {
      const stale = await tx.catalogAsset.findMany({
        where: { kind: 'cover', edition: { bookId, publication: { is: null } } },
      });
      for (const asset of stale) await deletePublicAsset(coverKey(asset));
    }
    return current ? catalogCoverUrl(current) : null;
  });
}
