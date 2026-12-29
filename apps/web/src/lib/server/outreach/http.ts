import 'server-only';
import { randomUUID } from 'node:crypto';
import { z } from 'zod';
import { accountBody } from '../account-request';
import { administrator } from '../admin';
import { auth } from '../auth';
import { MobileAuthError, mobileAuthFailure, requireMobileSession } from '../mobile-auth';
import { logException } from '@/logger';
import { admin } from './admin';
import { OutreachError } from './config';
import { reader, revoke } from './reader';

export function handle(isAdmin: boolean) {
  return async (request: Request) => {
    const requestId = randomUUID();
    let actor: string | undefined;
    const reply = (value: unknown, status = 200) =>
      Response.json(value, {
        status,
        headers: { 'X-Request-Id': requestId, 'Cache-Control': 'private, no-store' },
      });
    try {
      if (request.headers.get('origin') !== new URL(process.env.APP_ORIGIN || request.url).origin)
        throw new OutreachError('请求来源无效', 403);
      if (isAdmin) {
        actor = (await administrator())?.id;
        if (!actor) return reply({ error: '无权限' }, 403);
        return reply(await admin(actor, await accountBody(request, 4 * 1024 * 1024)));
      }
      const body = await accountBody(request, 16384);
      if (body.op === 'unregister') return reply(await revoke(body));
      const session = request.headers.has('authorization')
        ? await requireMobileSession(request)
        : null;
      actor = session?.user.id ?? (await auth())?.user?.id;
      if (
        !actor ||
        (request.headers.has('x-reader-user') && actor !== request.headers.get('x-reader-user'))
      )
        return reply({ error: '请先登录' }, 401);
      const country = request.headers.get('cf-ipcountry') || '';
      return reply(
        await reader(
          actor,
          session?.sessionId || null,
          body,
          /^[A-Z]{2}$/.test(country) ? country : '',
        ),
      );
    } catch (error) {
      logException(isAdmin ? 'outreach.admin' : 'outreach.request', error, { requestId, actor });
      if (error instanceof MobileAuthError) return mobileAuthFailure(error);
      if (error instanceof OutreachError)
        return reply({ error: error.message, requestId }, error.status);
      if (error instanceof z.ZodError)
        return reply(
          {
            error: '参数无效',
            issues: error.issues.map((x) => x.path.join('.') + ' ' + x.message),
            requestId,
          },
          400,
        );
      if (error instanceof SyntaxError) return reply({ error: '请求格式无效', requestId }, 400);
      return reply({ error: '暂时无法处理，请稍后重试', requestId }, 503);
    }
  };
}
