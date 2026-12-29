import 'server-only';
import { z } from 'zod';
import { accountBody } from '../account-request';
import { administrator } from '../admin';
import { auth } from '../auth';
import { MobileAuthError, mobileAuthFailure, requireMobileSession } from '../mobile-auth';
import { logException, currentRequestId } from '@/logger';
import { billingFailure, guestHash } from './charging';
import { BillingError } from './config';
import { PaymentsError } from './order-records';
import { adminBilling } from './admin';
import { store } from './store';

export function handler(admin: boolean) {
  return async (request: Request) => {
    const requestId = currentRequestId();
    const reply = (data: unknown, status = 200) =>
      Response.json(data, {
        status,
        headers: { 'X-Request-Id': requestId, 'Cache-Control': 'private, no-store' },
      });
    let actor: string | undefined;
    try {
      const native = !admin && request.headers.has('authorization');
      const mobileGuest = !admin && !native && request.headers.has('x-fiction-guest');
      if (
        request.method !== 'GET' &&
        request.headers.get('origin') !== new URL(process.env.APP_ORIGIN || request.url).origin
      )
        throw new BillingError('origin', '无效请求来源', 403);
      const session = native ? await requireMobileSession(request) : null;
      actor = admin
        ? (await administrator())?.id
        : session
          ? session.user.id
          : mobileGuest
            ? guestHash(request)
            : (await auth())?.user?.id;
      if (!actor) return reply({ error: '请先登录' }, admin ? 403 : 401);
      if (request.headers.has('x-reader-user') && actor !== request.headers.get('x-reader-user'))
        return reply({ error: '账号已切换' }, 401);
      const body =
        request.method === 'GET'
          ? undefined
          : await accountBody(request, admin ? 4 * 1024 * 1024 : 16384);
      return reply(
        admin
          ? await adminBilling(actor, body)
          : await store(request, actor, mobileGuest ? null : (session?.platform ?? 'web'), body),
      );
    } catch (error) {
      logException(admin ? 'billing.admin' : 'billing.request', error, { requestId, actor });
      if (error instanceof MobileAuthError) return mobileAuthFailure(error);
      if (error instanceof PaymentsError) {
        const status = { CONFLICT: 409, NOT_FOUND: 404, UNAVAILABLE: 503, BAD_REQUEST: 400 }[
          error.code
        ];
        return reply(
          {
            error: '订单状态已变化，请重新加载',
            code: 'order_' + error.code.toLowerCase(),
            requestId,
          },
          status,
        );
      }
      if (error instanceof z.ZodError || error instanceof SyntaxError)
        return reply(
          {
            error: '请求参数无效',
            issues:
              error instanceof z.ZodError
                ? error.issues.map((i) => i.path.join('.') + ' ' + i.message)
                : [],
          },
          400,
        );
      return billingFailure(error) ?? reply({ error: '暂时无法处理，请稍后刷新', requestId }, 503);
    }
  };
}
