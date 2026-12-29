import { apiFetch } from '@/lib/api-fetch';
import { useEffect, useRef, useState } from 'react';
import Link from 'next/link';
import { ListRestart, LoaderCircle, RefreshCw } from 'lucide-react';
import type { ReconciliationStatus } from '@/lib/server/billing/reconciliation-api';
import type { AdminOrder } from '@/lib/server/billing/order-history';
import { credentialText } from '@/lib/billing-constraints';
import { useAdminLanguage, type Translate } from '../admin-language';
import { Check, Dialog, Field, caption, platforms, providers, time } from '../billing/controls';
import { label, money } from './common';

type Job = ReconciliationStatus['jobs'][number];
const endpoint = '/api/admin/orders/reconciliation';
const kinds: Record<Job['kind'], [string, string]> = {
  manual: ['单笔补偿', 'Manual check'],
  order: ['自动补单', 'Automatic recovery'],
  subscription: ['订阅补偿', 'Subscription recovery'],
  channel: ['渠道同步', 'Gateway sync'],
  audit: ['支付对账', 'Payment reconciliation'],
};
const states: Record<Job['state'], [string, string]> = {
  queued: ['排队中', 'Queued'],
  running: ['执行中', 'Running'],
  verified: ['已核验', 'Verified'],
  pending: ['待支付确认', 'Awaiting payment confirmation'],
  unavailable: ['暂不可核验', 'Unavailable'],
  failed: ['失败', 'Failed'],
  mismatch: ['账目不符', 'Mismatch'],
};
const discrepancies: Record<string, [string, string]> = {
  order_delivery: ['订单状态与发货记录不符', 'Order status differs from fulfillment'],
  payment_delivery: ['支付与发货记录不符', 'Payment differs from fulfillment'],
  payment_status: ['交易状态与订单不符', 'Payment and order states differ'],
  credit_receipt: ['积分发放凭据缺失或金额不符', 'Missing or mismatched credit receipt'],
  subscription_delivery: [
    '订阅周期或会员权益发放记录缺失',
    'Missing subscription cycle or entitlement record',
  ],
  cash_identity: [
    '资金流水与交易编号或币种不符',
    'Cash entry, payment reference or currency mismatch',
  ],
  cash_total: ['收款与退款净额不符', 'Net charges and refunds do not reconcile'],
};
const workerMessages: Record<string, string> = {
  'Retry native verification': '重试商店验单',
  'Unconfirmed payment': '支付尚未确认',
  'Retry failed reconciliation': '重试未通过的对账任务',
  'Verify provider history': '核对渠道历史交易',
  'Renewal or trial check': '核验续订或试用期',
  'Provider credentials missing': '缺少支付平台凭据',
  'Verification failed, see protected worker logs':
    '核验失败，请按任务编号查看受保护的 Worker 日志',
  'Retry scheduled': '已安排重试',
};
function describe(value: string, t: Translate) {
  if (Object.hasOwn(workerMessages, value)) return t(workerMessages[value], value);
  if (!Object.hasOwn(discrepancies, value)) return value || '—';
  return t(...discrepancies[value]) + ' · ' + value;
}
function describeJob(job: Job, t: Translate) {
  if (job.kind !== 'channel' || !job.detail.startsWith('{')) return describe(job.detail, t);
  try {
    const window = JSON.parse(job.detail);
    if (
      typeof window?.from === 'string' &&
      typeof window.to === 'string' &&
      Number.isInteger(window.checked) &&
      Number.isInteger(window.issues)
    ) {
      return (
        t('检查', 'Checked') +
        ' ' +
        window.checked +
        ' · ' +
        t('异常', 'Issues') +
        ' ' +
        window.issues +
        '\n' +
        time(window.from, t) +
        ' – ' +
        time(window.to, t)
      );
    }
  } catch (error) {
    if (!(error instanceof SyntaxError)) throw error;
  }
  return job.detail;
}
function isAlert(job: Job) {
  return !job.resolvedAt && ['failed', 'mismatch', 'unavailable'].includes(job.state);
}
function jobState(state: string, t: Translate) {
  const names = states[state as Job['state']];
  return names ? t(...names) : state;
}
function failure(response: Response, t: Translate) {
  const id = response.headers.get('x-request-id');
  const messages: Record<number, string> = {
    400: t('请检查订单编号和补偿原因。', 'Check the order ID and reason.'),
    401: t('登录账号已切换，请重新加载页面。', 'Your account changed. Reload this page.'),
    403: t('请从本站使用管理员账号访问。', 'Use an administrator account on this site.'),
    404: t('订单不存在或已删除。', 'Order missing or deleted.'),
    409: t('订单状态发生变化，请刷新后重试。', 'Order state changed. Refresh and try again.'),
  };
  return new Error(
    [
      messages[response.status] ??
        t(
          '补单服务暂不可用，请先刷新任务记录。',
          'Recovery service unavailable. Refresh the job list.',
        ),
      id,
    ]
      .filter(Boolean)
      .join(' · '),
  );
}

export function VerifyOrder({
  actor,
  order,
  queued,
}: {
  actor: string;
  order: AdminOrder;
  queued: () => void;
}) {
  const t = useAdminLanguage();
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [approved, setApproved] = useState(false);
  const [reason, setReason] = useState('');
  const [error, setError] = useState('');
  const [receipt, setReceipt] = useState<{ id: string; state: string }>();
  const lock = useRef(false);
  const text = reason.trim();
  const valid =
    !!text &&
    text.length <= 1500 &&
    !credentialText.test(text) &&
    !/[\u0000\ud800-\udfff]/u.test(text);
  async function submit() {
    if (!valid || !approved || lock.current) return;
    lock.current = true;
    setBusy(true);
    setError('');
    try {
      const response = await apiFetch(endpoint, {
        method: 'POST',
        cache: 'no-store',
        headers: { 'Content-Type': 'application/json', 'X-Reader-User': actor },
        body: JSON.stringify({ orderId: order.id, confirmed: true, reason: text }),
      });
      if (!response.ok) throw failure(response, t);
      const result: { id: string; state: string } = await response.json();
      setReceipt(result);
      setOpen(false);
      setReason('');
      setApproved(false);
      queued();
    } catch (e) {
      setApproved(false);
      setError(e instanceof Error ? e.message : t('提交失败', 'Request failed'));
    } finally {
      setBusy(false);
      lock.current = false;
    }
  }
  return (
    <>
      <button
        className="admin-button"
        onClick={() => {
          setOpen(true);
          setApproved(false);
          setError('');
        }}
      >
        <ListRestart size={14} />
        {t('单笔补偿', 'Recover order')}
      </button>
      {receipt && (
        <span className="admin-message" role="status">
          {t('任务已受理，提交时状态', 'Request accepted. Initial state')} ·{' '}
          {jobState(receipt.state, t)} · <code>{receipt.id}</code>
        </span>
      )}
      {open && (
        <Dialog
          title={t('确认单笔补偿', 'Confirm order recovery')}
          busy={busy}
          close={() => setOpen(false)}
        >
          <p className="admin-note">
            {t(
              '服务端将向支付渠道核验这笔订单，按核验结果补齐遗漏的履约记录。提交后请查看任务状态，重复请求会复用正在处理的任务。',
              'The server will verify the payment with its gateway and reconcile missing fulfillment. Check job status after submission. Repeat requests reuse the active job.',
            )}
          </p>
          <div className="admin-inset">
            <strong>{caption(order.name, t) || order.sku}</strong> · {order.sku} ·{' '}
            {label(order.platform, t)}
            <p>
              {t('订单', 'Order')} · <code>{order.id}</code> · {label(order.status, t)}
            </p>
            <p>
              {t('账号', 'Customer')} · {order.customer.email || order.customer.id}
            </p>
            <p>
              {t('报价', 'Quote')} · {money(order.amount, order.currency)}
            </p>
            {order.settlement && (
              <p>
                {t('平台实收', 'Verified payment')} ·{' '}
                {money(order.settlement.actual, order.settlement.currency)}
              </p>
            )}
            {order.payments.map((payment) => (
              <p key={payment.id}>
                {label(payment.gateway, t)} · {label(payment.status, t)} ·{' '}
                <code>{payment.transactionId || payment.id}</code>
              </p>
            ))}
          </div>
          <Field
            label={t('补偿原因（必填，记录到操作历史）', 'Reason (required for audit)')}
            multiline
            required
            value={reason}
            change={(v) => {
              setReason(v);
              setApproved(false);
            }}
          />
          {text && !valid && (
            <p className="admin-danger">
              {t(
                '原因不能超过 1500 字，请勿填写任何凭据。',
                'Use up to 1,500 characters. Do not enter credentials.',
              )}
            </p>
          )}
          <Check
            label={t(
              '我已核对账号和订单，确认提交平台核验任务',
              'I checked the customer and order and confirm gateway verification',
            )}
            value={approved}
            change={setApproved}
          />
          {error && (
            <div className="admin-message" role="alert">
              {error}
              <p>
                {t(
                  '若请求结果不明，请先刷新任务记录。',
                  'If the outcome is unclear, refresh the job list first.',
                )}
              </p>
            </div>
          )}
          <div className="admin-actions justify-end">
            <button className="admin-button" onClick={() => setOpen(false)}>
              {t('取消', 'Cancel')}
            </button>
            <button
              className="admin-button admin-primary"
              disabled={busy || !approved || !valid}
              onClick={() => void submit()}
            >
              {busy && <LoaderCircle className="animate-spin" size={14} />}
              {t('确认提交', 'Confirm & queue')}
            </button>
          </div>
        </Dialog>
      )}
    </>
  );
}

function JobList({ rows, current }: { rows: Job[]; current?: string }) {
  const t = useAdminLanguage();
  const [alertsOnly, setAlertsOnly] = useState(false);
  const alerts = rows.filter(isAlert);
  const visible = alertsOnly ? alerts : rows;
  return (
    <div className="b-stack">
      <div className="admin-actions">
        <h3 className="mr-auto">{t('任务记录', 'Job history')}</h3>
        <button
          className={'admin-button ' + (!alertsOnly ? 'admin-primary' : '')}
          aria-pressed={!alertsOnly}
          onClick={() => setAlertsOnly(false)}
        >
          {t('全部', 'All')} · {rows.length}
        </button>
        <button
          className={'admin-button ' + (alertsOnly ? 'admin-primary' : '')}
          aria-pressed={alertsOnly}
          onClick={() => setAlertsOnly(true)}
        >
          {t('待排查', 'Needs attention')} · {alerts.length}
        </button>
      </div>
      {!visible.length ? (
        <p className="admin-note">
          {alertsOnly
            ? t('最近任务中没有待排查记录。', 'No recent jobs need attention.')
            : t('暂无任务。', 'No jobs yet.')}
        </p>
      ) : (
        <div className="b-scroll">
          <table className="b-table">
            <thead>
              <tr>
                <th>{t('任务与订单', 'Job & order')}</th>
                <th>{t('渠道与类型', 'Channel & type')}</th>
                <th>{t('处理状态', 'State')}</th>
                <th>{t('结果摘要', 'Result')}</th>
                <th>{t('操作人和原因', 'Actor & reason')}</th>
                <th>{t('任务时间', 'Job dates')}</th>
              </tr>
            </thead>
            <tbody>
              {visible.map((job) => (
                <tr key={job.id}>
                  <td>
                    <code>{job.id}</code>
                    {job.orderId && job.orderId !== current && (
                      <p>
                        <Link
                          prefetch={false}
                          className="admin-link"
                          href={'/admin/orders/detail/' + encodeURIComponent(job.orderId)}
                        >
                          {t('订单', 'Order')} · {job.orderId}
                        </Link>
                      </p>
                    )}
                  </td>
                  <td>
                    {t(...kinds[job.kind])}
                    <p className="admin-subtle">{job.platform ? providers[job.platform] : '—'}</p>
                  </td>
                  <td>
                    <span
                      className="admin-badge"
                      data-tone={
                        job.resolvedAt || job.state === 'verified'
                          ? 'success'
                          : ['failed', 'mismatch'].includes(job.state)
                            ? 'error'
                            : isAlert(job)
                              ? 'warning'
                              : undefined
                      }
                    >
                      {jobState(job.state, t)}
                      {job.resolvedAt && job.state !== 'verified' && (
                        <> · {t('已解决', 'Resolved')}</>
                      )}
                    </span>
                    <p className="admin-subtle">
                      {t('尝试', 'Attempts')} · {job.attempts}
                    </p>
                  </td>
                  <td className="whitespace-pre-wrap">{describeJob(job, t)}</td>
                  <td>
                    {job.actor === 'worker' || !job.actor ? t('系统', 'System') : job.actor}
                    <p className="admin-subtle whitespace-pre-wrap">
                      {job.actor === 'worker' ? describe(job.reason, t) : job.reason || '—'}
                    </p>
                  </td>
                  <td className="orders-dates">
                    {t('创建', 'Created')} {time(job.createdAt, t)}
                    <br />
                    {t('更新', 'Updated')} {time(job.updatedAt, t)}
                    {job.resolvedAt && (
                      <>
                        <br />
                        {t('解决', 'Resolved')} {time(job.resolvedAt, t)}
                      </>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
}

export function Reconciliation({
  actor,
  order,
  revision = 0,
}: {
  actor: string;
  order?: AdminOrder;
  revision?: number;
}) {
  const t = useAdminLanguage();
  const [data, setData] = useState<ReconciliationStatus>();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [refresh, setRefresh] = useState(0);
  const [expanded, setExpanded] = useState(false);
  const id = order?.id;
  const endpointQuery = id ? '?' + new URLSearchParams({ orderId: id }).toString() : '';
  useEffect(() => {
    const controller = new AbortController();
    let timer: ReturnType<typeof setTimeout> | undefined;
    let running = false;
    async function read() {
      if (running || controller.signal.aborted) return;
      running = true;
      setBusy(true);
      try {
        const response = await apiFetch(endpoint + endpointQuery, {
          headers: { 'X-Reader-User': actor },
          cache: 'no-store',
          signal: controller.signal,
        });
        if (!response.ok) throw failure(response, t);
        const value: ReconciliationStatus = await response.json();
        if (controller.signal.aborted) return;
        setData(value);
        setError('');
      } catch (e) {
        if (controller.signal.aborted) return;
        setData(undefined);
        setError(
          e instanceof Error
            ? e.message
            : t('对账状态读取失败。', 'Could not load reconciliation status.'),
        );
      } finally {
        running = false;
        if (!controller.signal.aborted) {
          setBusy(false);
          timer = setTimeout(() => {
            if (!document.hidden) void read();
          }, 20000);
        }
      }
    }
    function visible() {
      if (!document.hidden) {
        clearTimeout(timer);
        void read();
      }
    }
    document.addEventListener('visibilitychange', visible);
    void read();
    return () => {
      controller.abort();
      clearTimeout(timer);
      document.removeEventListener('visibilitychange', visible);
    };
  }, [actor, endpointQuery, refresh, revision, t]);
  const alerts = data?.jobs.filter(isAlert).length ?? 0;
  return (
    <div className="b-box b-stack">
      <div className="admin-actions">
        <h2>
          {order
            ? t('订单核验与补偿', 'Verification & recovery')
            : t('自动补单与支付对账', 'Automatic recovery & reconciliation')}
        </h2>
        {data && (
          <>
            <span className="admin-badge" data-tone={data.worker.online ? 'success' : 'error'}>
              {data.worker.online
                ? t('Worker 在线', 'Worker online')
                : t('Worker 离线', 'Worker offline')}
            </span>
            <span className="admin-badge">
              {t('待处理', 'Pending')} · {data.pending}
            </span>
            <span className="admin-badge" data-tone={data.failed ? 'error' : undefined}>
              {t('未解决异常', 'Open exceptions')} · {data.failed}
            </span>
          </>
        )}
        <button
          className="admin-button admin-ghost ms-auto"
          aria-label={t('刷新对账状态', 'Refresh reconciliation')}
          disabled={busy}
          onClick={() => setRefresh((v) => v + 1)}
        >
          <RefreshCw className={busy ? 'animate-spin' : ''} size={14} />
          {t('刷新状态', 'Refresh status')}
        </button>
        {order && (
          <VerifyOrder
            actor={actor}
            order={order}
            queued={() => {
              setExpanded(true);
              setRefresh((v) => v + 1);
            }}
          />
        )}
      </div>
      {error && (
        <p className="admin-message" role="alert">
          {error}
        </p>
      )}
      {data && (
        <>
          <div className="admin-actions">
            <span className="admin-subtle">
              {t('最近心跳', 'Last heartbeat')} ·{' '}
              {data.worker.heartbeat ? time(data.worker.heartbeat, t) : '—'}
            </span>
            {!data.worker.online && (
              <span className="admin-warning">
                {t(
                  '任务可提交，等待 Worker 恢复后执行。',
                  'Queued jobs wait for the worker to recover.',
                )}
              </span>
            )}
            <button
              className="admin-link ms-auto"
              aria-expanded={expanded}
              onClick={() => setExpanded((v) => !v)}
            >
              {expanded
                ? t('收起记录', 'Hide jobs')
                : t('查看任务和异常', 'Show jobs and exceptions')}{' '}
              · {alerts} {t('条待排查', 'need attention')}
            </button>
          </div>
          {expanded && (
            <>
              <p className="admin-note">
                {order
                  ? t('仅展示当前订单的任务。', 'Jobs are scoped to this order.')
                  : t(
                      '以下为全站任务，不受订单筛选条件影响。',
                      'Site-wide jobs are independent of order filters.',
                    )}{' '}
                {t(
                  '优先展示未解决异常，最多 50 条。页面可见时每 20 秒刷新状态。',
                  'Up to 50 records, prioritizing open exceptions. Status refreshes every 20 seconds while visible.',
                )}
              </p>
              <div className="b-grid">
                {platforms.map(([platform]) => {
                  const channel = data.channels[platform];
                  return (
                    <div className="admin-inset" key={platform}>
                      <div className="admin-actions">
                        <b>{providers[platform]}</b>
                        <span
                          className="admin-badge"
                          data-tone={channel.configured ? 'success' : 'warning'}
                        >
                          {channel.configured
                            ? t('已配置', 'Configured')
                            : t('缺少凭据', 'Missing credentials')}
                        </span>
                      </div>
                      <p className="admin-subtle">
                        {t('最近成功', 'Last success')} ·{' '}
                        {channel.lastSuccess ? time(channel.lastSuccess, t) : '—'}
                      </p>
                    </div>
                  );
                })}
              </div>
              <JobList rows={data.jobs} current={id} />
            </>
          )}
        </>
      )}
    </div>
  );
}
