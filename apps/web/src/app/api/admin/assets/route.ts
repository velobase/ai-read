import { createHash, randomUUID } from 'node:crypto';
import { fileTypeFromBuffer } from 'file-type';
import { logException } from '@/logger';
import { administrator } from '@/lib/server/admin';
import { readAdminUpload, UploadError } from '@/lib/server/admin-upload';
import { accountBody } from '@/lib/server/account-request';
import {
  deletePublicAsset,
  listPublicMedia,
  mediaKey,
  publicAssetUrl,
  putPublicAsset,
} from '@/lib/server/public-assets';

export const runtime = 'nodejs';

const allowed = new Set(['jpg', 'png', 'webp', 'gif', 'mp4', 'webm', 'mp3', 'm4a', 'ogg', 'wav']);

async function handle(request: Request, action: () => Promise<Response>) {
  const requestId = randomUUID();
  try {
    if (!(await administrator()))
      return Response.json({ error: 'Administrator access required' }, { status: 403 });
    const response = await action();
    response.headers.set('X-Request-Id', requestId);
    return response;
  } catch (error) {
    logException('admin.assets', error, { method: request.method, requestId });
    const input = error instanceof UploadError;
    return Response.json(
      { error: input ? error.message : 'Unable to manage public media', requestId },
      { status: input ? 400 : 502, headers: { 'X-Request-Id': requestId } },
    );
  }
}

export function GET(request: Request) {
  return handle(request, async () => {
    const cursor = new URL(request.url).searchParams.get('cursor');
    return Response.json(await listPublicMedia(cursor || undefined));
  });
}

export function POST(request: Request) {
  return handle(request, async () => {
    const bytes = await readAdminUpload(request);
    // Derive type and key from the file. Never trust an uploaded filename or MIME header.
    const detected = await fileTypeFromBuffer(bytes);
    const ext = detected?.mime.startsWith('audio/ogg') ? 'ogg' : detected?.ext;
    if (!detected || !ext || !allowed.has(ext))
      return Response.json({ error: 'Unsupported media file' }, { status: 415 });
    const mime = ext === 'm4a' ? 'audio/mp4' : detected.mime;
    const key = `media/${createHash('sha256').update(bytes).digest('hex')}.${ext}`;
    await putPublicAsset(key, bytes, mime, 'public, max-age=60, must-revalidate');
    return Response.json(
      { url: publicAssetUrl(key), byteLength: bytes.length, mime },
      { status: 201 },
    );
  });
}

export function DELETE(request: Request) {
  return handle(request, async () => {
    const key = mediaKey((await accountBody(request)).url);
    if (!key) return Response.json({ error: 'Invalid media URL' }, { status: 400 });
    await deletePublicAsset(key);
    return Response.json({ ok: true });
  });
}
