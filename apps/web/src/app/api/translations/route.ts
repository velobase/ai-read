import { logException, observedRoute } from '@/logger';
import { billingFailure } from '@/lib/server/billing/charging';
import { auth } from '@/lib/server/auth';
import { authEnabled } from '@/lib/server/auth-config';
import { mobileGuest } from '@/lib/server/mobile-ai';
import {
  readTranslationChapter,
  ensureTranslation,
  translateVisibleParagraphs,
  translationManifest,
  TranslationRequestError,
} from '@/lib/server/translation-jobs';
import { requireMobileSession, MobileAuthError, mobileAuthFailure } from '@/lib/server/mobile-auth';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

async function identity(request: Request) {
  if (request.headers.has('authorization')) {
    const { user, platform } = await requireMobileSession(request);
    return { userId: user.id, platform };
  }
  if (request.headers.has('x-fiction-guest')) return mobileGuest(request);
  const userId = authEnabled() ? (await auth())?.user?.id : undefined;
  return userId && request.headers.get('x-reader-user') === userId
    ? { userId, platform: 'web' as const }
    : null;
}

// Readers observe durable server work; disconnecting never cancels translation.
async function handleGET(request: Request) {
  const params = new URL(request.url).searchParams;
  const bookId = params.get('bookId') || '';
  const language = params.get('language') || '';
  try {
    const session = await identity(request);
    const userId = session?.userId;
    if (!userId) return Response.json({ error: 'native_session_required' }, { status: 401 });
    const editionId = params.get('editionId');
    if (editionId && params.has('chapter')) {
      const index = Number(params.get('chapter'));
      if (!Number.isInteger(index) || index < 0)
        return Response.json({ error: 'translation_request_invalid' }, { status: 400 });
      return Response.json(
        await readTranslationChapter(userId, bookId, language, editionId, index),
      );
    }
    return Response.json(await translationManifest(userId, bookId, language));
  } catch (error) {
    if (error instanceof MobileAuthError) return mobileAuthFailure(error);
    logException('translation.read', error, {
      bookId,
      language,
      editionId: params.get('editionId'),
      chapter: params.get('chapter'),
    });
    const bill = billingFailure(error);
    if (bill) return bill;
    return Response.json(
      { error: error instanceof TranslationRequestError ? error.code : 'translation_load_failed' },
      { status: error instanceof TranslationRequestError ? error.status : 503 },
    );
  }
}

export const GET = observedRoute('api.translations.read', handleGET, '/api/translations');

async function handlePOST(request: Request) {
  try {
    const session = await identity(request);
    const userId = session?.userId;
    if (!userId) return Response.json({ error: 'native_session_required' }, { status: 401 });
    if (!request.headers.get('content-type')?.startsWith('application/json'))
      return Response.json({ error: 'translation_request_invalid' }, { status: 415 });
    if (!request.body)
      throw new TranslationRequestError('translation_request_invalid', '缺少书籍。');
    const reader = request.body.getReader();
    const chunks: Uint8Array[] = [];
    let bytes = 0;
    try {
      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        bytes += value.byteLength;
        if (bytes > 32 * 1024 * 1024) {
          await reader.cancel();
          throw new TranslationRequestError('translation_book_too_large', '书籍正文过大。', 413);
        }
        chunks.push(value);
      }
    } finally {
      reader.releaseLock();
    }
    const input = JSON.parse(Buffer.concat(chunks).toString('utf8'));
    if (!input || typeof input !== 'object' || !input.book)
      throw new TranslationRequestError('translation_request_invalid', '缺少书籍。');
    if (input.action === 'visible') {
      return Response.json(await translateVisibleParagraphs(userId, input, session.platform));
    }
    return Response.json(await ensureTranslation(userId, input, session.platform));
  } catch (error) {
    if (error instanceof MobileAuthError) return mobileAuthFailure(error);
    logException('translation.ensure', error);
    const bill = billingFailure(error);
    if (bill) return bill;
    return Response.json(
      { error: error instanceof TranslationRequestError ? error.code : 'translation_start_failed' },
      {
        status:
          error instanceof TranslationRequestError
            ? error.status
            : error instanceof SyntaxError
              ? 400
              : 503,
      },
    );
  }
}

export const POST = observedRoute('api.translations.write', handlePOST, '/api/translations');
