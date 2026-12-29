import { z } from 'zod';
import { currentRequestId, logException, observedRoute } from '@/logger';
import { administrator } from '@/lib/server/admin';
import { readAdminUpload, UploadError } from '@/lib/server/admin-upload';
import { saveStory, StoryInputError } from '@/lib/server/admin-stories';

export const runtime = 'nodejs';

async function handlePOST(request: Request) {
  const requestId = currentRequestId();
  try {
    if (!(await administrator())) return Response.json({ error: 'forbidden' }, { status: 403 });
    const type = request.headers.get('content-type');
    if (!type?.startsWith('multipart/form-data')) throw new StoryInputError('invalid');
    const body = await readAdminUpload(request);
    const form = await new Response(new Uint8Array(body), {
      headers: { 'Content-Type': type },
    }).formData();
    return Response.json(await saveStory(form));
  } catch (error) {
    logException('admin.stories.save', error, { requestId });
    const code =
      error instanceof StoryInputError
        ? error.message
        : error instanceof z.ZodError || error instanceof UploadError
          ? 'invalid'
          : (error as { code?: string })?.code === 'P2034'
            ? 'conflict'
            : 'failed';
    const status = code === 'failed' ? 500 : code === 'conflict' ? 409 : 400;
    return Response.json({ error: code, requestId }, { status });
  }
}

export const POST = observedRoute('api.admin.stories', handlePOST, '/api/admin/stories');
