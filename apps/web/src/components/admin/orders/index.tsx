'use client';

import { Fragment, useEffect, useState } from 'react';
import Link from 'next/link';
import {
  ChevronDown,
  ChevronRight,
  ChevronsLeft,
  ChevronsRight,
  ListFilter,
  Search,
  X,
} from 'lucide-react';
import type { AdminOrders } from '@/lib/server/billing/order-history';
import { useAdminLanguage } from '../admin-language';
import { Pagination } from '../pagination';
import { caption, time } from '../billing/controls';
import { label, money, PaymentList, Refresh, Status, useOrders } from './common';
import { Reconciliation, VerifyOrder } from './reconciliation';
export { OrderDetails } from './detail';

const choices = {
  status: ['PENDING', 'FULFILLED', 'CANCELLED', 'EXPIRED', 'REFUNDED'],
  type: ['NEW_PURCHASE', 'RENEWAL', 'UPGRADE', 'DOWNGRADE', 'PROMO_GRANT'],
  paymentStatus: ['PENDING', 'SUCCEEDED', 'FAILED', 'EXPIRED', 'REFUNDED', 'REQUIRES_ACTION'],
  gateway: ['APPLE', 'GOOGLE', 'STRIPE'],
};
const empty = { status: '', type: '', paymentStatus: '', gateway: '', dateFrom: '', dateTo: '' };

function Statistics({ result }: { result: AdminOrders }) {
  const t = useAdminLanguage();
  return (
    <div className="b-grid orders-overview">
      {[
        [t('匹配订单', 'Orders'), result.stats.total],
        [t('待支付', 'Pending'), result.stats.pending],
        [t('今日发货 UTC', 'Fulfilled today UTC'), result.stats.fulfilled],
      ].map(([title, count]) => (
        <div className="admin-inset" key={title}>
          <span className="admin-subtle">{title}</span>
          <strong>{count}</strong>
        </div>
      ))}
      <div className="admin-inset">
        <span className="admin-subtle">
          {t('净收款（含退款冲销）', 'Net payments after refunds')}
        </span>
        {!result.revenue.length && <strong>—</strong>}
        {result.revenue.map((r) => (
          <strong key={r.currency + String(r.sandbox)}>
            {r.sandbox && (
              <span className="admin-badge" data-tone="warning">
                {t('沙盒', 'Sandbox')}
              </span>
            )}{' '}
            {money(r.net, r.currency)}
          </strong>
        ))}
      </div>
    </div>
  );
}
function Rows({
  result,
  actor,
  queued,
}: {
  result: AdminOrders;
  actor: string;
  queued: () => void;
}) {
  const t = useAdminLanguage();
  const [expanded, setExpanded] = useState('');
  return (
    <div className="b-scroll orders-table">
      <table className="b-table">
        <thead>
          <tr>
            <th>{t('订单编号与创建时间', 'Order & creation date')}</th>
            <th>{t('用户', 'Customer')}</th>
            <th>{t('商品', 'Product')}</th>
            <th>{t('类型与平台', 'Type & platform')}</th>
            <th>{t('订单状态', 'Order status')}</th>
            <th>{t('支付状态', 'Payment status')}</th>
            <th>{t('报价与实收', 'Quote & settlement')}</th>
            <th>{t('详情', 'Details')}</th>
          </tr>
        </thead>
        <tbody>
          {result.items.map((item) => {
            const show = expanded === item.id;
            const url = '/admin/orders/detail/' + encodeURIComponent(item.id);
            const actual = item.settlement;
            return (
              <Fragment key={item.id}>
                <tr>
                  <td>
                    <div className="flex gap-2 items-start">
                      <button
                        type="button"
                        className="admin-button admin-icon admin-ghost"
                        aria-expanded={show}
                        aria-label={t('展开支付记录', 'Toggle payments') + ' ' + item.id}
                        onClick={() => setExpanded(show ? '' : item.id)}
                      >
                        {show ? <ChevronDown size={16} /> : <ChevronRight size={16} />}
                      </button>
                      <div>
                        <Link prefetch={false} className="admin-link" href={url}>
                          <code>{item.id}</code>
                        </Link>
                        <p className="admin-subtle mt-1">{time(item.createdAt, t)}</p>
                      </div>
                    </div>
                  </td>
                  <td>
                    <Link
                      className="admin-link"
                      prefetch={false}
                      href={'/admin/orders/' + encodeURIComponent(item.customer.id)}
                    >
                      {item.customer.name || item.customer.email || t('访客', 'Guest')}
                    </Link>
                    {item.customer.name && <p className="admin-subtle">{item.customer.email}</p>}
                    <p className="admin-subtle">{item.customer.id}</p>
                  </td>
                  <td>
                    <b>{caption(item.name, t) || item.sku}</b>
                    <p className="admin-subtle">
                      {item.sku} × {item.quantity}
                    </p>
                  </td>
                  <td>
                    {label(item.type, t)}
                    <p className="admin-subtle">{label(item.platform, t)}</p>
                  </td>
                  <td>
                    <Status code={item.status} />
                  </td>
                  <td>
                    {item.payments.length ? (
                      <>
                        <Status code={item.payments[0].status} />
                        <p className="admin-subtle">
                          {label(item.payments[0].gateway, t)} · {item.payments.length}
                        </p>
                      </>
                    ) : (
                      '—'
                    )}
                  </td>
                  <td>
                    <p className="admin-subtle">
                      {t('报价', 'Quoted')} {money(item.amount, item.currency)}
                    </p>
                    {actual && (
                      <b>
                        {t('实收', 'Paid')} {money(actual.actual, actual.currency)}
                      </b>
                    )}
                    {!!actual?.refunded && (
                      <p className="admin-danger">
                        {t('已退', 'Refund')} {money(actual.refunded, actual.currency)}
                      </p>
                    )}
                    {item.payments.some((p) => p.transactionId?.startsWith('sandbox:')) && (
                      <span className="admin-badge" data-tone="warning">
                        {t('沙盒', 'Sandbox')}
                      </span>
                    )}
                  </td>
                  <td>
                    <Link prefetch={false} href={url} className="admin-button">
                      {t('查看', 'Open')} <ChevronRight size={13} />
                    </Link>
                  </td>
                </tr>
                {show && (
                  <tr>
                    <td colSpan={8} className="orders-expanded">
                      <div className="admin-actions mb-3">
                        <VerifyOrder actor={actor} order={item} queued={queued} />
                      </div>
                      <PaymentList order={item} />
                    </td>
                  </tr>
                )}
              </Fragment>
            );
          })}
        </tbody>
      </table>
    </div>
  );
}

export function OrdersAdmin({ actor, userId }: { actor: string; userId?: string }) {
  const t = useAdminLanguage();
  const [queueRevision, refreshQueue] = useState(0);
  const [search, setSearch] = useState('');
  const [term, setTerm] = useState('');
  const [filters, setFilters] = useState(empty);
  const [show, setShow] = useState(false);
  const [page, setPage] = useState(1);
  const [size, setSize] = useState(20);
  useEffect(() => {
    const timer = setTimeout(() => {
      const value = search.trim();
      if (term !== value) {
        setTerm(value);
        setPage(1);
      }
    }, 400);
    return () => clearTimeout(timer);
  }, [search, term]);
  const params = new URLSearchParams({ page: String(page), pageSize: String(size) });
  if (userId) params.set('userId', userId);
  if (term) params.set('search', term);
  for (const [key, value] of Object.entries(filters)) if (value) params.set(key, value);
  const state = useOrders(actor, params.toString());
  const { data, error, loading } = state;
  const active = Object.values(filters).filter(Boolean).length;
  function update(key: keyof typeof empty, value: string) {
    setFilters((prev) => ({ ...prev, [key]: value }));
    setPage(1);
  }
  function clear() {
    setSearch('');
    setTerm('');
    setFilters(empty);
    setPage(1);
  }
  const titles = {
    status: t('订单状态', 'Order status'),
    type: t('订单类型', 'Order type'),
    paymentStatus: t('支付状态', 'Payment status'),
    gateway: t('支付渠道', 'Gateway'),
  };
  return (
    <div className="b-admin b-stack orders-admin" aria-busy={loading}>
      <div className="admin-heading">
        <div>
          <h1>{userId ? t('用户订单', 'Customer orders') : t('订单管理', 'Orders')}</h1>
          {userId && <p className="admin-subtle">{userId}</p>}
        </div>
        <div className="admin-actions">
          {userId && (
            <Link href="/admin/orders" className="admin-button" prefetch={false}>
              {t('全部订单', 'All orders')}
            </Link>
          )}
          <Refresh
            loading={loading}
            reload={() => {
              state.reload();
              refreshQueue((v) => v + 1);
            }}
          />
        </div>
      </div>
      <Reconciliation key={actor} actor={actor} revision={queueRevision} />
      <div className="admin-actions">
        <div className="orders-search">
          <Search size={16} />
          <input
            className="admin-input"
            type="search"
            value={search}
            maxLength={512}
            onChange={(e) => setSearch(e.target.value)}
            aria-label={t('搜索订单', 'Search orders')}
            autoComplete="off"
            placeholder={t(
              '搜索订单号、支付号、交易号、用户、邮箱或 SKU',
              'Search order, payment, transaction, user, email or SKU',
            )}
          />
        </div>
        <button className="admin-button" aria-expanded={show} onClick={() => setShow(!show)}>
          <ListFilter size={14} />
          {t('筛选', 'Filters')}
          {active > 0 && ' · ' + active}
        </button>
        {(!!active || !!search) && (
          <button className="admin-button admin-ghost" onClick={clear}>
            <X size={14} />
            {t('清空', 'Clear')}
          </button>
        )}
      </div>
      {show && (
        <div className="b-grid b-box">
          {(Object.keys(choices) as (keyof typeof choices)[]).map((key) => (
            <label key={key} className="admin-field">
              {titles[key]}
              <select
                className="admin-input"
                value={filters[key]}
                onChange={(e) => update(key, e.target.value)}
              >
                <option value="">{t('全部', 'All')}</option>
                {choices[key].map((code) => (
                  <option key={code} value={code}>
                    {label(code, t)}
                  </option>
                ))}
              </select>
            </label>
          ))}
          <label className="admin-field">
            {t('下单起始日 UTC', 'Ordered from UTC')}
            <input
              className="admin-input"
              type="date"
              max={filters.dateTo || undefined}
              value={filters.dateFrom}
              onChange={(e) => update('dateFrom', e.target.value)}
            />
          </label>
          <label className="admin-field">
            {t('下单截止日 UTC', 'Ordered through UTC')}
            <input
              className="admin-input"
              type="date"
              min={filters.dateFrom || undefined}
              value={filters.dateTo}
              onChange={(e) => update('dateTo', e.target.value)}
            />
          </label>
        </div>
      )}
      {error && (
        <p className="admin-message" role="alert">
          {error}
        </p>
      )}
      {loading && (
        <div className="admin-empty" role="status">
          {t('正在查询订单…', 'Loading orders…')}
        </div>
      )}
      {data && (
        <>
          <Statistics result={data} />
          <p className="admin-note">
            {t(
              '统计当前筛选命中的订单。移动端报价来自商品配置，实收与退款以平台验单为准。日期筛选按 UTC，列表时间按当前设备时区。',
              'Totals cover matching orders. Native quotes come from the catalog. Verified store amounts may differ. Date filters use UTC and displayed timestamps are local.',
            )}
          </p>
          {data.items.length ? (
            <Rows result={data} actor={actor} queued={() => refreshQueue((v) => v + 1)} />
          ) : (
            <p className="admin-empty">{t('没有匹配的订单', 'No matching orders')}</p>
          )}
          <div className="admin-heading">
            <div className="admin-actions">
              <label className="admin-actions">
                {t('每页', 'Page size')}
                <select
                  className="admin-input w-auto"
                  value={size}
                  onChange={(e) => {
                    setSize(+e.target.value);
                    setPage(1);
                  }}
                >
                  {[10, 20, 50, 100].map((n) => (
                    <option key={n} value={n}>
                      {n}
                    </option>
                  ))}
                </select>
              </label>
              <span className="admin-subtle">
                {data.items.length ? (page - 1) * size + 1 : 0}–
                {data.items.length ? (page - 1) * size + data.items.length : 0} / {data.stats.total}
              </span>
            </div>
            <div className="admin-actions">
              <button
                className="admin-button admin-icon"
                disabled={page === 1}
                aria-label={t('第一页', 'First page')}
                onClick={() => setPage(1)}
              >
                <ChevronsLeft size={14} />
              </button>
              <Pagination page={page} hasMore={page < data.totalPages} onChange={setPage} />
              <button
                className="admin-button admin-icon"
                disabled={!data.totalPages || page >= data.totalPages}
                aria-label={t('最后一页', 'Last page')}
                onClick={() => setPage(data.totalPages)}
              >
                <ChevronsRight size={14} />
              </button>
            </div>
          </div>
        </>
      )}
    </div>
  );
}
