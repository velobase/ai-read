import 'server-only';

export class UploadError extends Error {}

export async function readAdminUpload(request: Request) {
  const max = 30 * 1024 * 1024;
  if (Number(request.headers.get('content-length')) > max)
    throw new UploadError('File exceeds 30 MB');
  const reader = request.body?.getReader();
  if (!reader) throw new UploadError('Missing upload');
  const chunks: Uint8Array[] = [];
  let size = 0;
  try {
    while (true) {
      const next = await reader.read();
      if (next.done) break;
      size += next.value.byteLength;
      if (size > max) {
        await reader.cancel();
        throw new UploadError('File exceeds 30 MB');
      }
      chunks.push(next.value);
    }
  } finally {
    reader.releaseLock();
  }
  if (!size) throw new UploadError('Empty upload');
  return Buffer.concat(chunks, size);
}
