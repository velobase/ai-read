import { observedRoute } from '@/logger';
import { readAdminUpload } from '@/lib/server/admin-upload';
import { adminCatalogApi } from '@/lib/server/catalog-admin';
import { enqueueCatalogImport } from '@/lib/server/catalog';
export const runtime = 'nodejs';
async function handlePOST(request: Request, context: { params: Promise<{ id: string }> }) {
  return adminCatalogApi(async () => {
    const name = decodeURIComponent(request.headers.get('x-file-name') || '');
    if (!name || name.length > 200 || /[\\/\x00-\x1f]/.test(name))
      throw new Error('Invalid file name');
    const bytes = await readAdminUpload(request);
    return Response.json(await enqueueCatalogImport((await context.params).id, bytes, name));
  });
}

export const POST = observedRoute(
  'api.admin.catalog',
  handlePOST,
  '/api/admin/catalog/[id]/upload',
);
