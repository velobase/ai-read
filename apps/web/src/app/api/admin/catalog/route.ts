import { observedRoute } from '@/logger';
import { database } from '@/prisma/database';
import { adminCatalogApi } from '@/lib/server/catalog-admin';
import { catalogInclude, catalogMetadata } from '@/lib/server/catalog';
import { accountBody } from '@/lib/server/account-request';
async function handleGET() {
  return adminCatalogApi(async () =>
    Response.json({
      books: await database.catalogBook.findMany({
        include: catalogInclude,
        orderBy: { updatedAt: 'desc' },
      }),
      collections: await database.catalogCollection.findMany({
        include: { items: true },
        orderBy: { sortOrder: 'asc' },
      }),
    }),
  );
}
async function handlePOST(request: Request) {
  return adminCatalogApi(async () =>
    Response.json(
      await database.catalogBook.create({
        data: catalogMetadata(await accountBody(request, 16000)),
      }),
    ),
  );
}

export const GET = observedRoute('api.admin.catalog', handleGET, '/api/admin/catalog');
export const POST = observedRoute('api.admin.catalog', handlePOST, '/api/admin/catalog');
