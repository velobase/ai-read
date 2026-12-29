import { observedRoute, logException } from '@/logger';
import { database } from '@/prisma/database';
import { readCatalogAsset } from '@/lib/server/catalog-storage';
export const runtime = 'nodejs';
async function handleGET(request: Request, context: { params: Promise<{ slug: string }> }) {
  const { slug } = await context.params;
  const book = await database.catalogBook.findUnique({
    where: { slug },
    include: { publication: { include: { edition: { include: { assets: true } } } } },
  });
  const publication = book?.publication;
  const expected = new URL(request.url).searchParams.get('edition');
  if (!publication || (expected && expected !== publication.editionId))
    return Response.json(
      { error: 'This edition is no longer available. Refresh the bookstore.' },
      { status: 404 },
    );
  const file = publication.edition.assets.find((a) => a.kind === 'bundle');
  if (!file) return new Response(null, { status: 404 });
  try {
    const bytes = await readCatalogAsset(file);
    return new Response(new Uint8Array(bytes), {
      headers: {
        'Cache-Control': 'private, no-store',
        'Content-Type': file.mime,
        'Content-Length': String(bytes.length),
        'X-Content-SHA256': file.sha256,
        'Content-Disposition': `attachment; filename="${slug}.json"`,
      },
    });
  } catch (error) {
    logException('catalog.asset', error, { slug, editionId: publication.editionId });
    return Response.json({ error: 'Download failed. Please retry.' }, { status: 503 });
  }
}

export const GET = observedRoute('api.catalog.download', handleGET, '/api/catalog/[slug]/download');
