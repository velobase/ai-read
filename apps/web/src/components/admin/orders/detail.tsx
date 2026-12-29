import Link from 'next/link';
import { Reconciliation } from './reconciliation';
import { ArrowLeft } from 'lucide-react';
import type { ReactNode } from 'react';
import type { AdminOrder } from '@/lib/server/billing/order-history';
import { useAdminLanguage } from '../admin-language';
import { Section, caption, time } from '../billing/controls';
import { label, money, PaymentList, Refresh, Status, useOrders } from './common';

function Grid({ items }: { items: [string, ReactNode][] }) {
  return (
    <dl className="b-grid">
      {items.map(([name, value]) => (
        <div key={name}>
          <dt className="admin-subtle">{name}</dt>
          <dd>{value ?? '—'}</dd>
        </div>
      ))}
    </dl>
  );
}
function Settlement({ order }: { order: AdminOrder }) {
  const t = useAdminLanguage();
  const payment = order.settlement;
  const delivery = order.delivery;
  return (
    <Section title={t('验单、退款与发货', 'Verification, refunds & fulfillment')}>
      {!payment || !delivery ? (
        <p className="admin-note">{t('尚无发货记录。', 'Not fulfilled yet.')}</p>
      ) : (
        <Grid
          items={[
            [t('发货关联支付号', 'Payment ID'), payment.paymentId],
            [t('验单实收', 'Verified amount'), money(payment.actual, payment.currency)],
            [t('累计退款', 'Total refunds'), money(payment.refunded, payment.currency)],
            [
              t('最近退款变更', 'Last refund change'),
              payment.refundAt ? time(payment.refundAt, t) : null,
            ],
            [t('入账积分（含赠送）', 'Granted credits including bonus'), delivery.credits],
            [t('其中赠送', 'Bonus included'), delivery.bonus],
            [t('已收回积分', 'Reversed credits'), delivery.reversed],
            [t('发货时间', 'Fulfilled'), time(delivery.completedAt, t)],
            [t('权益开始', 'Period starts'), delivery.startsAt ? time(delivery.startsAt, t) : null],
            [t('权益结束', 'Period ends'), delivery.endsAt ? time(delivery.endsAt, t) : null],
          ]}
        />
      )}
      {order.cycle && (
        <Grid
          items={[
            [t('订阅周期编号', 'Cycle ID'), order.cycle.id],
            [t('期数', 'Cycle number'), order.cycle.sequence],
            [t('周期类型', 'Cycle type'), label(order.cycle.type, t)],
            [t('权益状态', 'Entitlement status'), <Status code={order.cycle.status} />],
          ]}
        />
      )}
      {order.effects.length > 0 && (
        <div className="admin-actions">
          <b>{t('发货明细', 'Fulfillment steps')}</b>
          {order.effects.map((effect) => (
            <span key={effect.key} className="admin-badge" data-tone="success">
              {label(effect.key, t)} · {time(effect.at, t)}
            </span>
          ))}
        </div>
      )}
    </Section>
  );
}
function Transactions({ order }: { order: AdminOrder }) {
  const t = useAdminLanguage();
  return (
    <Section title={t('交易流水', 'Transactions') + ' · ' + order.transactions.length}>
      {!order.transactions.length ? (
        <p className="admin-note">{t('暂无交易。', 'No transactions.')}</p>
      ) : (
        <div className="b-scroll">
          <table className="b-table">
            <thead>
              <tr>
                <th>{t('交易类型', 'Type')}</th>
                <th>{t('金额', 'Amount')}</th>
                <th>{t('支付号', 'Payment ID')}</th>
                <th>{t('渠道交易号', 'Store transaction')}</th>
                <th>{t('流水号与外部编号', 'Transaction & external ID')}</th>
                <th>{t('事件编号', 'Event ID')}</th>
                <th>{t('交易与记录时间', 'Occurred & recorded')}</th>
              </tr>
            </thead>
            <tbody>
              {order.transactions.map((r) => (
                <tr key={r.id}>
                  <td>
                    {label(r.kind, t)}
                    <p className="admin-subtle">{label(r.gateway, t)}</p>
                  </td>
                  <td className={r.amount < 0 ? 'admin-danger' : 'b-added'}>
                    {money(r.amount, r.currency)}
                  </td>
                  <td>
                    <code>{r.paymentId}</code>
                  </td>
                  <td>
                    <code>{r.transactionId}</code>
                  </td>
                  <td>
                    <code>{r.id}</code>
                    <p className="admin-subtle">{r.externalId}</p>
                  </td>
                  <td>
                    <code>{r.eventId}</code>
                  </td>
                  <td className="orders-dates">
                    {time(r.occurredAt, t)}
                    <p className="admin-subtle">{time(r.recordedAt, t)}</p>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </Section>
  );
}
function Callbacks({ order }: { order: AdminOrder }) {
  const t = useAdminLanguage();
  return (
    <Section
      title={t('支付回调', 'Webhook deliveries') + ' · ' + order.callbacks.length}
      hint={t(
        '仅显示关联到此订单的验签回调。排查失败时可使用请求编号定位服务端日志。',
        'Only verified notifications linked to the order are shown. Use the request ID to locate server logs.',
      )}
    >
      {!order.callbacks.length ? (
        <p className="admin-note">{t('尚无关联回调。', 'No matching callbacks.')}</p>
      ) : (
        <div className="b-scroll">
          <table className="b-table">
            <thead>
              <tr>
                <th>{t('事件类型', 'Event')}</th>
                <th>{t('处理状态', 'Status')}</th>
                <th>{t('处理次数', 'Attempts')}</th>
                <th>{t('渠道交易号', 'Store transaction')}</th>
                <th>{t('事件编号', 'Event ID')}</th>
                <th>{t('请求编号', 'Request ID')}</th>
                <th>{t('处理时间线', 'Processing dates')}</th>
              </tr>
            </thead>
            <tbody>
              {order.callbacks.map((c) => (
                <tr key={c.id}>
                  <td>
                    {c.kind}
                    <p className="admin-subtle">{label(c.gateway, t)}</p>
                  </td>
                  <td>
                    <Status code={c.status} />
                  </td>
                  <td>{c.attempts}</td>
                  <td>
                    <code>{c.transactionId || '—'}</code>
                  </td>
                  <td>
                    <code>{c.eventId}</code>
                  </td>
                  <td>
                    <code>{c.requestId || '—'}</code>
                  </td>
                  <td className="orders-dates">
                    {t('接收', 'Received')} {time(c.receivedAt, t)}
                    <br />
                    {t('更新', 'Updated')} {time(c.updatedAt, t)}
                    <br />
                    {t('完成', 'Processed')} {c.processedAt ? time(c.processedAt, t) : '—'}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </Section>
  );
}

export function OrderDetails({ actor, id }: { actor: string; id: string }) {
  const t = useAdminLanguage();
  const state = useOrders(actor, new URLSearchParams({ orderId: id }).toString());
  const { data, loading, error } = state;
  const order = data?.items[0];
  const snapshot = order?.snapshot;
  return (
    <div className="b-admin orders-admin" aria-busy={loading}>
      <div className="admin-heading">
        <div className="admin-actions">
          <Link
            href="/admin/orders"
            prefetch={false}
            className="admin-button admin-icon"
            aria-label={t('返回订单列表', 'Back to orders')}
          >
            <ArrowLeft size={16} />
          </Link>
          <h1>{t('订单详情', 'Order details')}</h1>
          {order && <Status code={order.status} />}
          {order?.payments.some((p) => p.transactionId?.startsWith('sandbox:')) && (
            <span className="admin-badge" data-tone="warning">
              {t('沙盒', 'Sandbox')}
            </span>
          )}
        </div>
        <Refresh {...state} />
      </div>
      {error && (
        <p role="alert" className="admin-message">
          {error}
        </p>
      )}
      {loading && <div className="admin-empty">{t('正在查询订单…', 'Loading order…')}</div>}
      {data && !order && (
        <div className="admin-empty">{t('找不到这笔订单。', 'Order not found.')}</div>
      )}
      {order && (
        <>
          <p>
            <code>{order.id}</code>
          </p>
          <div className="mt-4">
            <Reconciliation key={actor + ':' + order.id} actor={actor} order={order} />
          </div>
          <Section title={t('订单信息', 'Order information')}>
            <Grid
              items={[
                [t('订单类型', 'Order type'), label(order.type, t)],
                [t('平台', 'Platform'), label(order.platform, t)],
                [t('下单报价', 'Quoted amount'), money(order.amount, order.currency)],
                [t('数量', 'Quantity'), order.quantity],
                [t('创建时间', 'Created'), time(order.createdAt, t)],
                [t('更新时间', 'Updated'), time(order.updatedAt, t)],
                [t('支付有效期至', 'Pay before'), time(order.expiresAt, t)],
                [t('配置版本', 'Configuration'), 'v' + order.version],
                [
                  t('付费墙与分组', 'Paywall & variant'),
                  [order.wall, order.variant].filter(Boolean).join(' · ') || null,
                ],
              ]}
            />
            <p className="admin-note">
              {t(
                '下单报价来自当时的渠道配置。移动端实际扣款金额及币种以平台验单为准。',
                'The quote comes from the order snapshot. On mobile the verified store currency and amount apply.',
              )}
            </p>
          </Section>
          <Section
            title={t('用户', 'Customer')}
            actions={
              <Link
                href={'/admin/orders/' + encodeURIComponent(order.customer.id)}
                prefetch={false}
                className="admin-button"
              >
                {t('查看该用户全部订单', 'View all customer orders')}
              </Link>
            }
          >
            <Grid
              items={[
                [t('用户 ID', 'User ID'), order.customer.id],
                [
                  t('姓名', 'Name'),
                  order.customer.name ?? (!order.customer.email ? t('访客', 'Guest') : null),
                ],
                [t('邮箱', 'Email'), order.customer.email],
              ]}
            />
          </Section>
          <Section title={t('商品快照', 'Product snapshot')}>
            <Grid
              items={[
                [t('商品名称', 'Product name'), caption(order.name, t) || order.sku],
                ['SKU', order.sku],
                [
                  t('类型', 'Product type'),
                  snapshot?.kind === 'subscription'
                    ? t('订阅', 'Subscription')
                    : t('积分包', 'Credit pack'),
                ],
                [t('渠道商品 ID', 'Store product ID'), snapshot?.mapping?.productId],
                [t('基础计划', 'Base plan'), snapshot?.mapping?.basePlan || null],
                [t('活动 ID', 'Campaign ID'), snapshot?.campaign || null],
              ]}
            />
            {snapshot && (
              <details>
                <summary>{t('查看下单时商品配置', 'Show original product configuration')}</summary>
                <pre className="admin-inset orders-json" dir="ltr">
                  {JSON.stringify(snapshot, null, 2)}
                </pre>
              </details>
            )}
          </Section>
          <Section title={t('支付记录', 'Payments') + ' · ' + order.payments.length}>
            <PaymentList order={order} />
          </Section>
          <Settlement order={order} />
          <Transactions order={order} />
          <Callbacks order={order} />
        </>
      )}
    </div>
  );
}
