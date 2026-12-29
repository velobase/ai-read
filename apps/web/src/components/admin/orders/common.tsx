import { apiFetch } from '@/lib/api-fetch';
import { useEffect, useState } from 'react';
import { LoaderCircle, RefreshCw } from 'lucide-react';
import type { AdminOrder, AdminOrders } from '@/lib/server/billing/order-history';
import { useAdminLanguage, type Translate } from '../admin-language';
import { time } from '../billing/controls';

const labels: Record<string, [string, string]> = {
  TRIAL: ['试用', 'Trial'],
  ACTIVE: ['生效中', 'Active'],
  SCHEDULED: ['待生效', 'Scheduled'],
  credits: ['发放积分', 'Credits granted'],
  membership: ['会员权益', 'Membership'],
  PENDING: ['待支付', 'Pending'],
  FULFILLED: ['已发货', 'Fulfilled'],
  CANCELLED: ['已取消', 'Cancelled'],
  EXPIRED: ['已过期', 'Expired'],
  REFUNDED: ['已退款', 'Refunded'],
  SUCCEEDED: ['已支付', 'Paid'],
  FAILED: ['失败', 'Failed'],
  REQUIRES_ACTION: ['待操作', 'Action required'],
  NEW_PURCHASE: ['新购', 'New purchase'],
  RENEWAL: ['续订', 'Renewal'],
  UPGRADE: ['升级', 'Upgrade'],
  DOWNGRADE: ['降级', 'Downgrade'],
  PROMO_GRANT: ['活动赠送', 'Promo grant'],
  APPLE: ['Apple App Store', 'Apple App Store'],
  GOOGLE: ['Google Play', 'Google Play'],
  STRIPE: ['Stripe', 'Stripe'],
  ONE_OFF_CHARGE: ['一次性支付', 'One-off charge'],
  SUBSCRIPTION_INITIAL_CHARGE: ['订阅首期', 'First subscription payment'],
  SUBSCRIPTION_RENEWAL_CHARGE: ['订阅续费', 'Subscription renewal'],
  REFUND: ['退款', 'Refund'],
  REFUND_REVERSED: ['退款撤销', 'Refund reversed'],
  RECEIVED: ['已接收', 'Received'],
  PROCESSING: ['处理中', 'Processing'],
  PROCESSED: ['已处理', 'Processed'],
  ios: ['iOS', 'iOS'],
  android: ['Android', 'Android'],
  web: ['Web', 'Web'],
};
export function label(code: string, t: Translate) {
  const names = labels[code];
  return names ? t(...names) : code;
}
export function Status({ code }: { code: string }) {
  const t = useAdminLanguage();
  const tone = ['FULFILLED', 'SUCCEEDED', 'PROCESSED'].includes(code)
    ? 'success'
    : code === 'FAILED'
      ? 'error'
      : ['RECEIVED', 'PENDING', 'REQUIRES_ACTION', 'PROCESSING', 'REFUNDED'].includes(code)
        ? 'warning'
        : undefined;
  return (
    <span className="admin-badge" data-tone={tone}>
      {label(code, t)}
    </span>
  );
}

// Revenue totals arrive as decimal strings to preserve exact bigint sums.
export function money(minor: string | number, currency: string) {
  const code = currency.toUpperCase();
  if (!/^[A-Z]{3}$/.test(code)) return code + ' ' + minor;
  const digits =
    new Intl.NumberFormat('en', { style: 'currency', currency: code }).resolvedOptions()
      .maximumFractionDigits ?? 2;
  const amount = BigInt(minor);
  const parts = (amount < 0n ? -amount : amount).toString().padStart(digits + 1, '0');
  const whole = BigInt(digits ? parts.slice(0, -digits) : parts).toLocaleString('en-US');
  return (amount < 0n ? '−' : '') + code + ' ' + whole + (digits ? '.' + parts.slice(-digits) : '');
}

export function useOrders(actor: string, query: string) {
  const t = useAdminLanguage();
  const [revision, setRevision] = useState(0);
  const [data, setData] = useState<AdminOrders>();
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  useEffect(() => {
    const controller = new AbortController();
    async function load() {
      setError('');
      setLoading(true);
      try {
        const response = await apiFetch('/api/admin/orders?' + query, {
          headers: { 'X-Reader-User': actor },
          cache: 'no-store',
          signal: controller.signal,
        });
        if (!response.ok) {
          const id = response.headers.get('x-request-id');
          const reason =
            response.status === 403
              ? t('需要管理员权限', 'Administrator access required')
              : response.status === 401
                ? t('账号已切换，请重新载入', 'Account changed. Reload the page')
                : response.status === 400
                  ? t('请检查筛选条件及起止日期', 'Check filter values and dates')
                  : t('订单暂时无法读取', 'Could not load orders');
          throw new Error([reason, id].filter(Boolean).join(' · '));
        }
        const result = await response.json();
        if (!controller.signal.aborted) setData(result);
      } catch (e) {
        if (!controller.signal.aborted)
          setError(e instanceof Error ? e.message : t('订单读取失败', 'Could not load orders'));
      } finally {
        if (!controller.signal.aborted) setLoading(false);
      }
    }
    void load();
    return () => controller.abort();
  }, [actor, query, revision, t]);
  return {
    data: !error && !loading ? data : undefined,
    loading,
    error,
    reload: () => setRevision((v) => v + 1),
  };
}
export function Refresh({ loading, reload }: { loading: boolean; reload: () => void }) {
  const t = useAdminLanguage();
  return (
    <button className="admin-button" disabled={loading} onClick={reload}>
      {loading ? <LoaderCircle className="animate-spin" size={14} /> : <RefreshCw size={14} />}
      {t('刷新', 'Refresh')}
    </button>
  );
}
export function PaymentList({ order }: { order: AdminOrder }) {
  const t = useAdminLanguage();
  if (!order.payments.length)
    return <p className="admin-note">{t('尚无支付记录。', 'No payment attempts.')}</p>;
  return (
    <div className="b-scroll">
      <table className="b-table">
        <thead>
          <tr>
            <th>{t('支付编号', 'Payment ID')}</th>
            <th>{t('支付渠道', 'Gateway')}</th>
            <th>{t('支付状态', 'Status')}</th>
            <th>{t('申请金额', 'Requested amount')}</th>
            <th>{t('渠道交易号', 'Gateway transaction')}</th>
            <th>{t('订阅编号', 'Subscription ID')}</th>
            <th>{t('支付时间线', 'Payment dates')}</th>
          </tr>
        </thead>
        <tbody>
          {order.payments.map((p) => (
            <tr key={p.id}>
              <td>
                <code>{p.id}</code>
              </td>
              <td>
                {label(p.gateway, t)}
                <div className="admin-subtle">
                  {p.recurring ? t('订阅', 'Subscription') : t('一次性', 'One-off')}
                </div>
              </td>
              <td>
                <Status code={p.status} />
              </td>
              <td>{money(p.amount, p.currency)}</td>
              <td>
                <code>{p.transactionId || '—'}</code>
              </td>
              <td>
                <code>{p.subscriptionId || '—'}</code>
              </td>
              <td className="orders-dates">
                {t('创建', 'Created')} {time(p.createdAt, t)}
                <br />
                {t('更新', 'Updated')} {time(p.updatedAt, t)}
                <br />
                {t('到期', 'Expires')} {time(p.expiresAt, t)}
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}
