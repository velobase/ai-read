import type { OrderPage, OrderSummary } from './orders';
import type { BillingSnapshot, Offer, Entry, Copy, TaskView } from './billing';
import { notifyBalanceChange, type BillingPrompt } from './billing-events';

export type BillingCommand = Partial<BillingPrompt> & {
  op:
    | 'snapshot'
    | 'claim'
    | 'exchange'
    | 'invite'
    | 'select'
    | 'view'
    | 'createOrder'
    | 'verify'
    | 'abandonPayment'
    | 'checkout'
    | 'portal'
    | 'history'
    | 'orders'
    | 'restore'
    | 'linkGuest';
  receipt?: {
    productId: string;
    transactionId?: string;
    signedTransaction?: string;
    purchaseToken?: string;
  };
  key?: string;
  version?: number;
  sku?: string;
  task?: string;
  code?: string;
  wallId?: string;
  variant?: string;
  cursor?: string;
  orderId?: string;
};
export type BillingTab = 'store' | 'tasks' | 'history' | 'orders' | 'rates';
export type Receipt = { orderId: string; paymentId: string };
type Message =
  | 'synced'
  | 'pending'
  | 'scheduled'
  | 'cancel'
  | 'claimed'
  | 'linked'
  | 'updated'
  | 'unavailable'
  | 'processing'
  | 'restored';
type State = {
  snapshot?: BillingSnapshot;
  orders?: OrderPage;
  order?: OrderSummary;
  visible: boolean;
  tab: BillingTab;
  active: string;
  pending: string;
  notice?: Message;
  error?: string;
  prices: Record<string, string>;
  prompt: BillingPrompt;
};
type CheckoutResult = 'scheduled' | 'cancel' | Receipt | BillingSnapshot;
export type BillingDriver = {
  send: <T>(command: BillingCommand) => Promise<T>;
  prices?: (snapshot: BillingSnapshot) => Promise<Record<string, string>>;
  checkout: (
    data: BillingSnapshot,
    offer: Offer,
    command: BillingCommand,
  ) => Promise<CheckoutResult>;
  restore?: (data: BillingSnapshot) => Promise<void>;
  manage: (data: BillingSnapshot, command: BillingCommand) => Promise<void>;
  key: () => string;
  current: () => boolean;
};

/** Active plans are managed through the original store. A grant is not a paid plan. */
export function canBuy(d: BillingSnapshot, offer: Offer) {
  const m = d.member;
  if (offer.kind === 'pack' || !m || m.platform === 'admin') return true;
  if (m.platform !== d.platform || m.sku === offer.sku) return false;
  if (m.platform === 'web' && !d.portal) return false;
  return (
    !!m.group &&
    m.group === offer.group &&
    m.period === offer.period &&
    m.rank !== offer.rank &&
    (!m.changeTo || m.changeTo.includes(offer.sku))
  );
}

export class BillingController {
  private state: State = {
    visible: false,
    tab: 'store',
    active: '',
    pending: '',
    prices: {},
    prompt: { trigger: 'store' },
  };
  private listeners = new Set<() => void>();
  private revision = 0;
  private impression = '';
  private receipt?: Receipt;
  private retryKey?: { request: string; value: string };

  constructor(private driver: BillingDriver) {}
  get = () => this.state;
  subscribe = (listener: () => void) => {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  };
  private update(patch: Partial<State>) {
    this.state = { ...this.state, ...patch };
    for (const listener of this.listeners) listener();
  }
  private current(token: number) {
    return this.revision === token && this.driver.current();
  }
  private async run(pending: string, work: (token: number) => Promise<void>, silent = false) {
    if (this.state.pending || !this.driver.current()) return;
    const token = ++this.revision;
    this.update({ pending, notice: undefined, error: undefined });
    try {
      await work(token);
    } catch (err) {
      if (!this.current(token)) return;
      console.error('[billing]', pending, err);
      if (!silent) {
        const message = err instanceof Error ? err.message : '';
        this.update({
          error: /Play Billing/.test(message) ? 'play_unavailable' : message || 'unavailable',
        });
      }
    } finally {
      if (this.current(token)) this.update({ pending: '' });
    }
  }
  private track(op: 'view' | 'select', sku?: string) {
    const d = this.state.snapshot;
    if (!d?.wall || !this.state.visible) return;
    const id = JSON.stringify([d.version, d.wallId, d.wall.id]);
    if (op === 'view' && this.impression === id) return;
    this.impression = id;
    void this.driver
      .send({
        op,
        ...this.state.prompt,
        version: d.version,
        wallId: d.wallId,
        variant: d.wall.id,
        sku,
      })
      .catch((error) => console.error('[billing]', op, error));
  }
  private async display(d: BillingSnapshot, token: number, patch: Partial<State> = {}) {
    if (!this.current(token)) return;
    if (!d.enabled) {
      const direct = (patch.prompt || this.state.prompt).trigger === 'store';
      this.update({ snapshot: d, visible: direct, tab: 'orders', prices: {}, notice: undefined });
      if (direct) await this.loadOrders(token);
      return;
    }
    const available = d.offers.filter((o) => canBuy(d, o));
    const active =
      [patch.active ?? this.state.active, d.wall?.preferred, available[0]?.sku].find((sku) =>
        available.some((o) => o.sku === sku),
      ) || '';
    this.update({ ...patch, snapshot: d, active, prices: {} });
    if (patch.notice === 'synced' || patch.notice === 'restored' || patch.notice === 'linked')
      notifyBalanceChange();
    this.track('view');
    if (d.payments && this.driver.prices && d.offers.length) {
      const prices = await this.driver.prices(d);
      if (this.current(token)) {
        const next = prices[active] ? active : available.find((o) => prices[o.sku])?.sku;
        this.update({ prices, active: next || active });
      }
    }
  }
  peek() {
    if (this.state.visible) return;
    return this.run(
      'peek',
      async (token) => {
        const d = await this.driver.send<BillingSnapshot>({ op: 'snapshot', trigger: 'store' });
        if (!this.current(token)) return;
        this.update({ snapshot: d });
        if (!d.enabled) await this.loadOrders(token);
      },
      true,
    );
  }
  open(
    prompt: BillingPrompt = { trigger: 'store' },
    result?: 'success' | 'cancel',
    receipt?: Receipt,
  ) {
    const low = prompt.trigger === 'low';
    if (low && (this.state.visible || this.state.pending)) return;
    if (['load', 'peek', 'low'].includes(this.state.pending)) {
      this.revision++;
      this.update({ pending: '' });
    }
    if (this.state.pending || this.state.visible) return;
    this.impression = '';
    if (!low) this.update({ visible: true, prompt, snapshot: undefined, active: '', tab: 'store' });
    return this.run(
      low ? 'low' : 'load',
      async (token) => {
        const d = await this.driver.send<BillingSnapshot>({ op: 'snapshot', ...prompt });
        if (!this.current(token) || (low && !d.wall)) return;
        if (result === 'success') {
          this.receipt = receipt;
          await this.sync(token, d, receipt);
          return;
        }
        await this.display(d, token, {
          visible: true,
          prompt,
          tab: 'store',
          active: '',
          notice:
            result === 'cancel'
              ? 'cancel'
              : this.receipt
                ? (await this.confirmed(this.receipt))
                  ? 'synced'
                  : 'pending'
                : undefined,
        });
      },
      low,
    );
  }
  dismiss() {
    if (
      this.state.pending &&
      this.state.notice !== 'processing' &&
      !['load', 'low', 'peek', 'refresh', 'history', 'orders'].includes(this.state.pending)
    )
      return;
    this.revision++;
    this.update({ visible: false, pending: '' });
  }
  setTab(tab: BillingTab) {
    if (this.state.pending) return;
    this.update({ tab, order: undefined });
    if (tab === 'orders') void this.orders();
  }
  private async loadOrders(token: number, orderId?: string, cursor?: string) {
    const page = await this.driver.send<OrderPage>({ op: 'orders', orderId, cursor });
    if (!this.current(token)) return;
    if (orderId) {
      const order = page.items.find((o) => o.id === orderId);
      if (!order) throw new Error('order_not_found');
      this.update({ order });
      return;
    }
    const previous = cursor ? this.state.orders?.items || [] : [];
    const items = [...previous, ...page.items.filter((o) => !previous.some((p) => p.id === o.id))];
    this.update({ orders: { items, nextCursor: page.nextCursor }, order: undefined });
  }
  orders(orderId?: string, cursor?: string) {
    return this.run('orders', (token) => this.loadOrders(token, orderId, cursor));
  }
  orderList() {
    this.update({ order: undefined });
  }
  showOffers(action: string) {
    return this.run('load', async (token) => {
      const prompt = { trigger: 'manual', action } as const;
      const d = await this.driver.send<BillingSnapshot>({ op: 'snapshot', ...prompt });
      await this.display(d, token, { prompt, tab: 'store', active: '' });
    });
  }
  select(sku: string) {
    const d = this.state.snapshot;
    if (this.state.pending || !d?.offers.some((o) => o.sku === sku && canBuy(d, o))) return;
    this.update({ active: sku });
    this.track('select', sku);
  }
  refresh() {
    if (this.state.tab === 'orders') return this.orders(this.state.order?.id);
    return this.run('refresh', async (token) => {
      this.retryKey = undefined;
      const d = await this.driver.send<BillingSnapshot>({ op: 'snapshot', ...this.state.prompt });
      await this.display(d, token, {
        notice: this.receipt
          ? (await this.confirmed(this.receipt))
            ? 'synced'
            : 'pending'
          : 'updated',
      });
    });
  }
  more() {
    const d = this.state.snapshot;
    if (!d?.cursor) return;
    return this.run('history', async (token) => {
      const page = await this.driver.send<BillingSnapshot>({
        op: 'history',
        cursor: d.cursor,
        ...this.state.prompt,
      });
      if (!this.current(token)) return;
      const entries = [
        ...d.entries,
        ...page.entries.filter((e) => !d.entries.some((first) => first.id === e.id)),
      ];
      this.update({ snapshot: { ...d, entries, cursor: page.cursor } });
    });
  }
  private operationKey(request: string) {
    if (this.retryKey?.request !== request) this.retryKey = { request, value: this.driver.key() };
    return this.retryKey.value;
  }
  redeem(op: 'claim' | 'exchange' | 'invite' | 'linkGuest', value = '') {
    return this.run(op, async (token) => {
      const key = this.operationKey(JSON.stringify([op, value]));
      const d = await this.driver.send<BillingSnapshot>({
        op,
        ...this.state.prompt,
        key,
        ...(op === 'claim' ? { task: value } : op === 'invite' ? { code: value.trim() } : {}),
      });
      this.retryKey = undefined;
      await this.display(d, token, { notice: op === 'linkGuest' ? 'linked' : 'claimed' });
    });
  }
  manage() {
    const d = this.state.snapshot;
    if (!d) return;
    return this.run('manage', async () =>
      this.driver.manage(d, { op: 'portal', key: this.driver.key(), ...this.state.prompt }),
    );
  }
  checkout() {
    const d = this.state.snapshot;
    const offer = d?.offers.find((o) => o.sku === this.state.active);
    if (
      !d?.payments ||
      !offer ||
      !canBuy(d, offer) ||
      (this.driver.prices && !this.state.prices[offer.sku])
    )
      return;
    if (
      d.member &&
      d.member.platform !== 'admin' &&
      offer.kind === 'subscription' &&
      d.platform === 'web'
    )
      return this.manage();
    return this.run('checkout', async (token) => {
      const key = this.operationKey(
        JSON.stringify(['checkout', d.version, offer.sku, d.wallId, d.wall?.id]),
      );
      const result = await this.driver.checkout(d, offer, {
        op: d.platform === 'web' ? 'checkout' : 'createOrder',
        ...this.state.prompt,
        key,
        version: d.version,
        sku: offer.sku,
        wallId: d.wallId,
        variant: d.wall?.id,
      });
      this.retryKey = undefined;
      if (!this.current(token)) return;
      if (result === 'cancel' && d.platform !== 'web') {
        await this.driver.send({ op: 'abandonPayment', key });
      }
      if (typeof result === 'object' && 'wallet' in result) {
        this.receipt = undefined;
        await this.display(result, token, { notice: 'synced' });
      } else if (typeof result === 'object') {
        this.receipt = result;
        this.update({ notice: 'pending' });
      } else {
        this.update({ notice: result });
      }
    });
  }
  restore() {
    const d = this.state.snapshot;
    if (!d) return;
    return this.run('restore', async (token) => {
      await this.driver.restore?.(d);
      if (this.current(token)) await this.sync(token, d);
    });
  }
  // Campaign deadlines use the server clock; never keep an expired price selected.
  watchOffers() {
    const d = this.state.snapshot;
    if (!d?.enabled || !this.state.visible || this.state.pending) return;
    const server = Date.parse(d.serverTime);
    const deadlines = d.offers.map((o) => Date.parse(o.expiresAt)).filter((n) => n > server);
    const delay = Math.min(...deadlines) - server;
    if (!Number.isFinite(delay) || delay > 2147483647) return;
    const handle = setTimeout(() => {
      if (this.state.visible) void this.refresh();
    }, delay);
    return () => clearTimeout(handle);
  }
  private async confirmed(receipt: Receipt) {
    try {
      const page = await this.driver.send<OrderPage>({ op: 'orders', orderId: receipt.orderId });
      const order = page.items.find((o) => o.id === receipt.orderId);
      const settled =
        !!order?.delivery?.completedAt &&
        order.status === 'FULFILLED' &&
        order.payments.some((p) => p.id === receipt.paymentId && p.status === 'SUCCEEDED');
      if (settled && this.receipt === receipt) this.receipt = undefined;
      return settled;
    } catch (error) {
      console.error('[billing] order delivery check', error);
      return false;
    }
  }
  // An external redirect is provisional until the matching order has a delivery record.
  private async sync(token: number, previous: BillingSnapshot, receipt?: Receipt) {
    if (!this.current(token)) return;
    this.update({ notice: 'processing' });
    let d = previous;
    let received = false;
    for (const delay of [0, 1000, 2000, 3000, 5000, 8000]) {
      if (delay) await new Promise((resolve) => setTimeout(resolve, delay));
      if (!this.current(token)) return;
      try {
        d = await this.driver.send<BillingSnapshot>({
          op: delay ? 'snapshot' : 'restore',
          ...this.state.prompt,
        });
        received = true;
      } catch (error) {
        console.error('[billing] sync', error);
        continue;
      }
      if (
        receipt
          ? await this.confirmed(receipt)
          : d.entries[0]?.id !== previous.entries[0]?.id ||
            d.member?.endsAt !== previous.member?.endsAt
      ) {
        return this.display(d, token, { notice: receipt ? 'synced' : 'restored' });
      }
      if (!d.enabled || (!receipt && delay >= 2000)) break;
    }
    await this.display(d, token, { notice: !receipt && received ? 'updated' : 'pending' });
  }
}

export function billingText(locale: string) {
  const zh = locale.startsWith('zh');
  const say = (cn: string, en: string) => (zh ? cn : en);
  const local = (value?: Copy) =>
    value?.[locale as keyof Copy] ||
    (zh ? value?.['zh-CN'] : value?.en) ||
    value?.en ||
    value?.['zh-CN'] ||
    '';
  const date = (utc: string) =>
    utc
      ? new Date(utc).toLocaleString(locale, {
          year: 'numeric',
          month: 'short',
          day: 'numeric',
          hour: '2-digit',
          minute: '2-digit',
        })
      : '';
  const number = (amount: number) => amount.toLocaleString(locale);
  const credits = (amount: number) => say(number(amount) + ' 积分', number(amount) + ' credits');
  const title = say('积分与会员', 'Credits & membership');
  const tabs: Record<BillingTab, string> = {
    store: say('商店', 'Store'),
    tasks: say('赚积分', 'Rewards'),
    history: say('明细', 'History'),
    orders: say('订单', 'Orders'),
    rates: say('计费规则', 'Rates'),
  };
  const messages: Record<Message, string> = {
    synced: say('已到账，可以继续阅读了。', 'Payment credited. You can return to your reading.'),
    processing: say('正在核对订单…', 'Checking your payment…'),
    pending: say(
      '等待到账，请稍后刷新，避免重复支付。',
      'Awaiting confirmation. Refresh shortly before paying again.',
    ),
    scheduled: say(
      '已预约换档，下个周期生效。',
      'Plan change scheduled for your next billing period.',
    ),
    cancel: say('已取消支付。', 'Checkout canceled.'),
    claimed: say('已完成，余额已更新。', 'Done. Balance updated.'),
    linked: say('游客购买已关联。', 'Guest purchases linked.'),
    updated: say('已刷新。', 'Up to date.'),
    unavailable: say('当前未开放。', 'Currently unavailable.'),
    restored: say('购买记录已恢复。', 'Purchases restored.'),
  };
  const error = (message: string) =>
    (
      ({
        quote_changed: say(
          '报价已变化，请刷新后重新选择。',
          'Offer changed. Refresh and select again.',
        ),
        subscription_conflict: say(
          '订阅状态与商店不一致，请先恢复购买。',
          'Subscription mismatch. Restore purchases first.',
        ),
        unavailable: say('暂时无法连接，请重试。', 'Unavailable. Please retry.'),
        play_unavailable: say(
          '暂时无法连接 Google Play，请检查设备是否支持并已登录 Google Play。',
          'Google Play is unavailable. Check that it is installed and signed in.',
        ),
        order_not_found: say('未找到此订单。', 'Order not found.'),
        invalid_receipt: say('商店订单暂时无法验证。', 'The store purchase could not be verified.'),
        invalid_invite: say(
          '邀请码无效、已使用或已过期。',
          'Invalid, used or expired invitation code.',
        ),
        no_rewards: say('暂无可兑换的奖励积分。', 'No reward credits to redeem.'),
        no_purchase: say(
          '尚未同步游客订单，请稍后重试。',
          'Guest purchases have not synced yet. Try again shortly.',
        ),
        guest_linked: say(
          '游客权益已关联，请刷新。',
          'Guest purchases already linked. Refresh to update.',
        ),
        guest_busy: say('请在当前任务结束后关联。', 'Finish the current task before linking.'),
        not_claimable: say('暂无可领取的奖励。', 'No rewards available to claim.'),
        managed_elsewhere: say(
          '请在原购买渠道管理订阅。',
          'Manage your subscription in its original store.',
        ),
        expired: say('订单已过期，请刷新后重新选择。', 'Order expired. Refresh and select again.'),
        repriced: say(
          '价格已更新，请刷新后重新选择。',
          'Prices changed. Refresh and select again.',
        ),
        account_changed: say('账号已切换，请重新打开。', 'Account changed. Reopen the store.'),
        invalid_checkout: say(
          '支付链接无效，请稍后重试。',
          'Invalid checkout link. Please try again.',
        ),
        payments_unavailable: say('暂时无法支付。', 'Payments unavailable.'),
        disabled: say('商店暂未开放。', 'Store unavailable.'),
        popup_blocked: say(
          '请允许弹窗后重试，或前往「我」中的积分与会员。',
          'Allow pop-ups or open Credits & membership from your profile.',
        ),
      }) as Record<string, string>
    )[message] || message;
  const actionName = (data: BillingSnapshot, id: string) =>
    local(data.actions.find((a) => a.id === id)?.name) || id;
  function entry(data: BillingSnapshot, e: Entry) {
    const kind =
      (
        {
          purchase: say('购买积分', 'Purchase'),
          subscription: say('会员订阅', 'Subscription'),
          refund: say('退款', 'Refund'),
          grant: say('赠送', 'Gift'),
          reward: say('任务奖励', 'Reward'),
          spend: say('消费', 'Usage'),
          expire: say('到期', 'Expired'),
          exchange:
            e.amount < 0
              ? say('转出奖励积分', 'Rewards redeemed')
              : say('转入永久积分', 'Converted to permanent credits'),
          transfer: say('关联游客购买', 'Guest transfer'),
          adjust: say('调整', 'Adjustment'),
          ai_free: say('AI 免费使用', 'Free AI usage'),
          reserve: say('预扣', 'Reserved'),
          release: say('退回预扣', 'Released'),
        } as Record<string, string>
      )[e.kind] || e.kind;
    const action =
      local(data.actions.find((a) => a.id === e.action)?.name) ||
      local(data.offers.find((o) => o.sku === e.action)?.name);
    return action ? kind + ' · ' + action : kind;
  }
  const taskInfo = (task: TaskView) =>
    [
      local(task.description),
      task.expiresDays
        ? say('积分有效期 ' + task.expiresDays + ' 天', 'Valid for ' + task.expiresDays + ' days')
        : '',
      task.readyAt && !task.claimable ? date(task.readyAt) : '',
    ]
      .filter(Boolean)
      .join(' · ');
  function rates(data: BillingSnapshot) {
    const units = {
      token: 'token',
      character: say('字', 'characters'),
      second: say('秒', 'seconds'),
      request: say('次', 'requests'),
      image: say('张', 'images'),
    };
    return data.actions
      .filter((a) => a.enabled)
      .map((a) => ({
        id: a.id,
        name: local(a.name),
        detail: a.freeAI
          ? say('免费 · 0 积分', 'Free · 0 credits')
          : [
              a.unit === 'token'
                ? say('按模型实际用量结算', 'Metered by model usage')
                : credits(a.price) + ' / ' + a.per + ' ' + units[a.unit],
              a.unit === 'token'
                ? say('每次最高扣费 ', 'Maximum charge per request ') +
                  credits(a.reserveCredits || 0)
                : '',
              a.freeCount ? say('免费 ' + a.freeCount + ' 次', a.freeCount + ' free') : '',
              a.memberOnly ? say('仅会员', 'Members only') : '',
            ]
              .filter(Boolean)
              .join(' · '),
      }));
  }
  function details(data: BillingSnapshot, o: Offer) {
    const period =
      o.period === 'month'
        ? say(' / 月', ' / month')
        : o.period === 'year'
          ? say(' / 年', ' / year')
          : '';
    const reward = [
      o.credits ? credits(o.credits) + period : '',
      o.bonus ? say('加赠 ', 'Bonus ') + credits(o.bonus) : '',
    ]
      .filter(Boolean)
      .join(' + ');
    const badge = [
      o.limit.firstPurchase ? say('首购', 'First purchase') : '',
      data.wall?.recommended === o.sku ? say('推荐', 'Recommended') : '',
      local(o.badge),
      local(o.label),
    ]
      .filter(Boolean)
      .join(' · ');
    const benefits = o.benefits.map((b) => {
      const name = actionName(data, b.action);
      if (data.actions.some((a) => a.id === b.action && a.freeAI))
        return name + say(' · 本平台免费', ' · Free on this platform');
      return (
        name +
        ' ' +
        [
          b.access === 'unlimited'
            ? say('不限次数', 'unlimited')
            : b.access === 'deny'
              ? say('不可用', 'excluded')
              : '',
          b.quota ? say('含 ' + b.quota + ' 次', b.quota + ' included') : '',
          b.discountPercent ? b.discountPercent + '% ' + say('优惠', 'off') : '',
        ]
          .filter(Boolean)
          .join(' ')
      );
    });
    const description = [
      local(o.description),
      ...benefits,
      o.limit.times
        ? say(
            (o.limit.days ? '每 ' + o.limit.days + ' 天' : '') + '限购 ' + o.limit.times + ' 次',
            'Limit ' + o.limit.times + (o.limit.days ? ' per ' + o.limit.days + ' days' : ''),
          )
        : '',
      o.expiresAt ? say('优惠截止 ', 'Offer ends ') + date(o.expiresAt) : '',
    ]
      .filter(Boolean)
      .join(' · ');
    return { name: local(o.name), reward, badge, description, period };
  }
  function wallet(data: BillingSnapshot) {
    const w = data.wallet;
    return [
      [say('永久', 'Permanent'), w.permanent],
      [say('会员', 'Membership'), w.subscription],
      [say('限时', 'Limited'), w.limited],
      [say('奖励', 'Rewards'), w.reward],
      [say('冻结', 'On hold'), w.held],
    ]
      .filter(([, amount]) => amount)
      .map(([label, amount]) => label + ' ' + number(Number(amount)))
      .join(' · ');
  }
  function membership(data: BillingSnapshot) {
    const m = data.member;
    if (!m) return '';
    return [
      local(m.name),
      (m.renewing ? say('续订于 ', 'Renews ') : say('到期于 ', 'Ends ')) + date(m.endsAt),
      ...Object.entries(m.remaining).map(
        ([id, n]) => actionName(data, id) + say(' 剩余 ', ' remaining ') + number(n),
      ),
    ].join(' · ');
  }
  return {
    say,
    local,
    date,
    number,
    credits,
    title,
    tabs,
    messages,
    error,
    entry,
    taskInfo,
    rates,
    details,
    wallet,
    membership,
    actionName,
  };
}
