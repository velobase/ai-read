import { syncCatalogCover } from '../apps/web/src/lib/server/catalog-covers';
import { database } from '../prisma/database';
import { logException } from '../logger';

export async function syncCatalogCovers(prune: boolean) {
  let after: string | undefined;
  let uploaded = 0;
  let failed = 0;
  for (;;) {
    const books = await database.catalogBook.findMany({
      where: {
        id: { gt: after },
        editions: {
          some: {
            ...(prune ? {} : { publication: { isNot: null } }),
            assets: { some: { kind: 'cover' } },
          },
        },
      },
      select: { id: true },
      orderBy: { id: 'asc' },
      take: 100,
    });
    if (!books.length) break;
    for (const { id: bookId } of books) {
      after = bookId;
      try {
        // The active edition may have changed since the page was loaded.
        const url = await syncCatalogCover(bookId, prune);
        if (!url) continue;
        uploaded++;
        console.info(JSON.stringify({ event: 'catalog.cover.uploaded', bookId, url }));
      } catch (error) {
        failed++;
        logException('catalog.cover.sync-failed', error, { bookId });
      }
    }
  }
  console.info(JSON.stringify({ event: 'catalog.cover.sync', prune, uploaded, failed }));
  if (failed) process.exitCode = 1;
}
