import { createHash } from 'node:crypto';
import { z } from 'zod';
import { auth } from '@/lib/server/auth';
import { authEnabled } from '@/lib/server/auth-config';
import { requireMobileSession, MobileAuthError, mobileAuthFailure } from '@/lib/server/mobile-auth';
import { logException, observedRoute } from '@/logger';
import { FictionError, storiesFor, type Owner } from '@/fiction';
import type { FictionSession } from '@/api-client/fiction';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

const id = z.uuid();
const name = z.string().trim().min(1);
const language = z.enum(['zh', 'en']);
const move = { op: z.literal('turn'), sessionId: id, headId: id, actionId: id };
const command = z.union([
  z.strictObject({ op: z.literal('start'), requestId: id, storyId: z.string(), language }),
  z.strictObject({ op: z.literal('fork'), requestId: id, sessionId: id, turnId: id, name }),
  z.strictObject({ op: z.literal('rename'), sessionId: id, name }),
  z.strictObject({ ...move, choice: z.number().int().nonnegative() }),
  z.strictObject({ ...move, text: z.string().trim().min(1) }),
]);

async function identify(req: Request): Promise<Owner> {
  if (req.headers.has('authorization'))
    return { userId: (await requireMobileSession(req)).user.id, guestHash: null };
  const userId = authEnabled() ? (await auth())?.user?.id : undefined;
  if (userId && userId === req.headers.get('x-reader-user')) return { userId, guestHash: null };
  const guest = id.safeParse(req.headers.get('x-fiction-guest'));
  if (userId || req.headers.has('x-reader-user') || !guest.success)
    throw new FictionError(
      'login_required',
      401,
      '请重新打开书架或登录。',
      'Reopen your library or sign in again.',
    );
  return { userId: null, guestHash: createHash('sha256').update(guest.data).digest('hex') };
}

function failure(error: unknown, zh: boolean) {
  const value =
    error instanceof FictionError
      ? error
      : error instanceof z.ZodError || error instanceof SyntaxError
        ? new FictionError(
            'invalid_request',
            400,
            '操作无效，请重试。',
            'Invalid request. Please try again.',
          )
        : new FictionError(
            'story_failed',
            502,
            '未能完成操作，请重试。',
            'Could not finish. Please try again.',
          );
  logException('fiction.request', error);
  return { status: value.status, body: { error: value.code, message: zh ? value.zh : value.en } };
}

function stream(zh: boolean, run: (send: (text: string) => void) => Promise<FictionSession>) {
  const encoder = new TextEncoder();
  let closed = false;
  const body = new ReadableStream({
    async start(controller) {
      const send = (frame: object) => {
        if (!closed) controller.enqueue(encoder.encode(JSON.stringify(frame) + '\n'));
      };
      try {
        const session = await run((text) => send({ type: 'text', text }));
        send({ type: 'done', session });
      } catch (error) {
        const info =
          error instanceof FictionError
            ? error
            : new FictionError(
                'generation_failed',
                502,
                '续写中断，原存档仍保留。请重试。',
                'Generation stopped. Your save is intact. Please retry.',
              );
        if (info !== error) logException('fiction.stream', error);
        send({ type: 'error', ...failure(info, zh).body });
      } finally {
        if (!closed) controller.close();
      }
    },
    // 客户端退到后台后仍将已经开始的回合保存，重试同一行动不会重复续写。
    cancel() {
      closed = true;
    },
  });
  return new Response(body, {
    headers: {
      'Content-Type': 'application/x-ndjson; charset=utf-8',
      'Cache-Control': 'no-store, no-transform',
      'X-Accel-Buffering': 'no',
    },
  });
}

async function handle(req: Request) {
  const search = new URL(req.url).searchParams;
  let zh = search.get('language') !== 'en' && !req.headers.get('accept-language')?.startsWith('en');
  try {
    const owner = await identify(req);
    const localPreview =
      process.env.NODE_ENV === 'development' &&
      !authEnabled() &&
      /^http:\/\/(localhost|127\.0\.0\.1):\d+$/.test(process.env.APP_ORIGIN ?? '');
    const stories = storiesFor(owner, { canGenerate: !!owner.userId || localPreview });
    if (req.method === 'GET') {
      if (search.has('sessionId')) {
        const session = await stories.open(id.parse(search.get('sessionId')));
        return Response.json(await session.read());
      }
      const locale = language.parse(search.get('language'));
      return Response.json(await stories.catalog(locale));
    }
    if (!req.headers.get('content-type')?.startsWith('application/json'))
      throw new FictionError('invalid_request', 415, '需要 JSON 请求。', 'Expected JSON.');
    const data = command.parse(await req.json());
    if (data.op === 'start')
      return Response.json(await stories.start(data.storyId, data.language, data.requestId));
    const session = await stories.open(data.sessionId);
    zh = session.language === 'zh';
    if (data.op === 'fork')
      return Response.json(await session.fork(data.turnId, data.name, data.requestId));
    if (data.op === 'rename') return Response.json(await session.rename(data.name));
    return stream(zh, (send) => session.advance(data, send));
  } catch (error) {
    if (error instanceof MobileAuthError) return mobileAuthFailure(error);
    const { status, body } = failure(error, zh);
    return Response.json(body, { status });
  }
}
export const GET = observedRoute('api.fiction', handle);
export const POST = observedRoute('api.fiction', handle);
