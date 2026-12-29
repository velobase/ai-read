import type { OrderSummary } from './orders';
import type { billingText } from './billing-client';

type Language = ReturnType<typeof billingText>;
type Group = { title: string; lines: string[] };

export function amountLabel(amountMinor: number, currency: string, locale: string) {
  const formatter = new Intl.NumberFormat(locale, {
    style: 'currency',
    currency,
    currencyDisplay: 'code',
  });
  const digits = formatter.resolvedOptions().maximumFractionDigits ?? 2;
  return formatter.format(amountMinor / 10 ** digits);
}

export function orderDisplay(locale: string, { say, local, date, number }: Language) {
  const channels = { web: 'Stripe', ios: 'Apple App Store', android: 'Google Play' };
  const labels: Record<string, string> = {
    NEW_PURCHASE: say('购买', 'New purchase'),
    RENEWAL: say('续订', 'Renewal'),
    UPGRADE: say('升级', 'Upgrade'),
    DOWNGRADE: say('降档', 'Downgrade'),
    PROMO_GRANT: say('活动赠送', 'Promotion'),
    PENDING: say('待处理', 'Pending'),
    FULFILLED: say('已发放', 'Delivered'),
    CANCELLED: say('已取消', 'Canceled'),
    EXPIRED: say('已过期', 'Expired'),
    REFUNDED: say('已退款', 'Refunded'),
    PARTIALLY_REFUNDED: say('部分退款', 'Partially refunded'),
    SUCCEEDED: say('已支付', 'Paid'),
    FAILED: say('未成功', 'Failed'),
    REQUIRES_ACTION: say('待确认', 'Action required'),
    PROCESSING: say('处理中', 'Processing'),
    ONE_OFF_CHARGE: say('实付', 'Charged'),
    SUBSCRIPTION_INITIAL_CHARGE: say('订阅实付', 'Subscription charge'),
    SUBSCRIPTION_RENEWAL_CHARGE: say('续订实付', 'Renewal charge'),
    PAYMENT: say('实付', 'Paid'),
    PURCHASE: say('购买', 'Purchase'),
    REFUND: say('退款', 'Refund'),
    REFUND_REVERSED: say('撤销退款', 'Refund reversed'),
    SALE: say('实付', 'Paid'),
  };
  const label = (s: string) => labels[s.toUpperCase()] || s;
  const amount = (v: { amount: number; currency: string }) =>
    amountLabel(v.amount, v.currency, locale);
  const transaction = (t: OrderSummary['transactions'][number]) =>
    label(t.kind) + ' · ' + amount(t);
  const summary = (o: OrderSummary) => ({
    title: local(o.name) || o.sku,
    status: label(o.status),
    subtitle: [channels[o.platform], label(o.type), date(o.createdAt)].join(' · '),
    amount: o.transactions.length
      ? o.transactions.map(transaction).join(' / ')
      : say('参考价 ', 'Reference ') + amount(o),
  });
  function groups(o: OrderSummary): Group[] {
    const paid = o.transactions.map((t) => ({
      title: transaction(t),
      lines: [
        date(t.occurredAt),
        say('交易流水号 ', 'Transaction ') + t.id,
        say('渠道交易号 ', 'Store reference ') + t.externalId,
      ],
    }));
    const delivery = o.delivery;
    const records: Group[] = [
      {
        title: summary(o).title + ' · ' + label(o.status),
        lines: [
          say('订单号 ', 'Order ') + o.id,
          summary(o).subtitle,
          o.sku + ' × ' + number(o.quantity),
          say('订单参考价 ', 'Order reference price ') + amount(o),
          o.status === 'PENDING' && o.expiresAt
            ? say('支付截止 ', 'Payment deadline ') + date(o.expiresAt)
            : '',
        ].filter(Boolean),
      },
    ];
    for (const p of o.payments)
      records.push({
        title: p.gateway + ' · ' + label(p.status),
        lines: [
          say('支付单号 ', 'Payment ') + p.id,
          date(p.createdAt),
          p.transactionId ? say('交易号 ', 'Transaction ') + p.transactionId : '',
          p.subscriptionId ? say('订阅号 ', 'Subscription ') + p.subscriptionId : '',
        ].filter(Boolean),
      });
    if (paid.length) records.push(...paid);
    else records.push({ title: say('暂无渠道交易记录', 'No store transactions yet'), lines: [] });
    records.push({
      title: delivery
        ? say('权益发放记录', 'Delivery')
        : say('暂无发放记录', 'No delivery recorded'),
      lines: delivery
        ? [
            date(delivery.completedAt),
            say('发放积分 ', 'Credits delivered ') + number(delivery.credits),
            delivery.bonus ? say('其中赠送 ', 'Bonus included ') + number(delivery.bonus) : '',
            delivery.reversed ? say('已收回 ', 'Reversed ') + number(delivery.reversed) : '',
            delivery.startsAt
              ? say('会员开始 ', 'Membership started ') + date(delivery.startsAt)
              : '',
            delivery.endsAt ? say('会员到期 ', 'Membership ends ') + date(delivery.endsAt) : '',
          ].filter(Boolean)
        : [],
    });
    return records;
  }
  return { summary, groups };
}
