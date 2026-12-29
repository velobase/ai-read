import { createHash } from 'node:crypto';
import { z } from 'zod';
import { auth } from '@/lib/server/auth';
import { authEnabled } from '@/lib/server/auth-config';
import { requireMobileSession, MobileAuthError, mobileAuthFailure } from '@/lib/server/mobile-auth';
import { logException, observedRoute } from '@/logger';
import { FictionError, sourceOf, storiesFor, storyModel, type Owner } from '@/fiction';
import {
  billingFailure,
  guestCanGenerate,
  requestPlatform,
  reserve,
  type Usage,
} from '@/lib/server/billing/charging';
import type { FictionSession } from '@/api-client/fiction';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

const id = z.uuid();
const name = z.string().trim().min(1);
const language = z.enum(['zh', 'en']);
const move = { op: z.literal('turn'), sessionId: id, headId: id, actionId: id };
const command = z.union([
  z.strictObject({
    op: z.literal('startStory'),
    requestId: id,
    storyId: z.string().min(1),
    language,
  }),
  z.strictObject({ op: z.literal('start'), requestId: id, source: sourceOf, language }),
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
  let zh = !req.headers.get('accept-language')?.startsWith('en');
  try {
    const owner = await identify(req);
    const platform = requestPlatform(req, !req.headers.has('authorization') && !!owner.userId);
    const localPreview =
      process.env.NODE_ENV === 'development' &&
      !authEnabled() &&
      /^http:\/\/(localhost|127\.0\.0\.1):\d+$/.test(process.env.APP_ORIGIN ?? '');
    const user = owner.userId || 'guest:' + owner.guestHash;
    const stories = storiesFor(owner, {
      canGenerate: !!owner.userId || localPreview || (await guestCanGenerate(user, platform)),
    });
    if (req.method === 'GET') {
      if (search.has('sessionId')) {
        const session = await stories.open(id.parse(search.get('sessionId')));
        return Response.json(await session.read());
      }
      if (search.has('catalog')) {
        const locale = language.parse(search.get('catalog'));
        return Response.json(await stories.catalog(locale));
      }
      const bookId = search.has('bookId')
        ? z.string().min(1).parse(search.get('bookId'))
        : undefined;
      return Response.json(await stories.continuations(bookId));
    }
    if (!req.headers.get('content-type')?.startsWith('application/json'))
      throw new FictionError('invalid_request', 415, '需要 JSON 请求。', 'Expected JSON.');
    const data = command.parse(await req.json());
    if (data.op === 'start' || data.op === 'startStory') {
      zh = data.language === 'zh';
      const hold = localPreview
        ? undefined
        : await reserve({
            user,
            platform,
            action: 'fiction.start',
            key: 'start:' + data.requestId,
            replayable: true,
            characters: data.op === 'start' ? Array.from(data.source.excerpt).length : 1,
          });
      try {
        const result =
          data.op === 'startStory'
            ? await stories.startStory(data.storyId, data.language, data.requestId)
            : await stories.start(data.source, data.language, data.requestId);
        await hold?.finish(true);
        return Response.json(result);
      } catch (error) {
        await hold?.cancel();
        throw error;
      }
    }
    const session = await stories.open(data.sessionId);
    zh = session.language === 'zh';
    if (data.op === 'fork')
      return Response.json(await session.fork(data.turnId, data.name, data.requestId));
    if (data.op === 'rename') return Response.json(await session.rename(data.name));
    const hold = localPreview
      ? undefined
      : await reserve({
          user,
          platform,
          action: 'fiction.turn',
          key: 'turn:' + data.sessionId + ':' + data.actionId,
          replayable: true,
          model: (await storyModel())?.modelId,
          characters: Array.from('text' in data ? data.text : ' ').length,
          guestIp:
            req.headers.get('x-forwarded-for')?.split(',').at(-2)?.trim() ||
            req.headers.get('x-real-ip') ||
            'unknown',
        });
    return stream(zh, async (send) => {
      try {
        let usage: Usage | undefined;
        const result = await session.advance(data, send, (u) => {
          usage = u;
        });
        const last = result.turns.at(-1);
        await hold?.finish(
          true,
          usage,
          last?.ending ? result.save.storyId + ':' + last.ending : undefined,
        );
        return result;
      } catch (error) {
        await hold?.cancel();
        throw error;
      }
    });
  } catch (error) {
    const bill = billingFailure(error);
    if (bill) return bill;
    if (error instanceof MobileAuthError) return mobileAuthFailure(error);
    const { status, body } = failure(error, zh);
    return Response.json(body, { status });
  }
}
export const GET = observedRoute('api.continuations', handle, '/api/continuations');
export const POST = observedRoute('api.continuations', handle, '/api/continuations');
