'use client';

import { useEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react';
import Link from 'next/link';
import { usePathname, useSearchParams } from 'next/navigation';
import { Check, Copy, LoaderCircle, RefreshCw, Wallet } from 'lucide-react';
import {
  billingText,
  canBuy,
  type BillingController,
  type BillingTab,
} from '@/api-client/billing-client';
import { orderDisplay } from '@/api-client/order-display';
import { onBillingPrompt } from '@/api-client/billing-events';
import { checkoutReturn, price, webBilling } from '@/lib/billing';
import { useI18n } from '@/lib/i18n/provider';
import { cn } from '@/lib/utils';
import { useIdentity } from '@/components/auth/identity-provider';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Dialog, DialogContent, DialogTitle } from '@/components/ui/dialog';
import { LibraryShell, PageHeading, SettingsRow } from '@/components/library/library-ui';

function useWallet(modal = false) {
  const user = useIdentity().user?.id;
  const { locale } = useI18n();
  const c = useMemo(() => webBilling(user, modal), [user, modal]);
  const state = useSyncExternalStore(c.subscribe, c.get, c.get);
  const visible = state.visible;
  useEffect(() => c.watchOffers(), [c, state.snapshot, state.pending, visible]);
  useEffect(() => {
    if (!visible) return;
    const refresh = () => {
      if (document.visibilityState === 'visible') void c.refresh();
    };
    window.addEventListener('focus', refresh);
    return () => window.removeEventListener('focus', refresh);
  }, [visible, c]);
  return { c, state, user, lang: billingText(locale), locale };
}

export function BillingEntry() {
  const {
    c,
    state: { snapshot: d, orders },
    user,
    lang,
  } = useWallet();
  useEffect(() => {
    if (user) void c.peek();
  }, [user, c]);
  if (!user || !d || (!d.enabled && !orders?.items.length && !d.member)) return null;
  return (
    <SettingsRow
      href="/me/billing"
      title={d.enabled ? lang.title : lang.say('我的订单', 'My orders')}
      detail={d.enabled ? lang.credits(d.wallet.available) : undefined}
    />
  );
}

export function BillingHost() {
  const wallet = useWallet(true);
  const { user, c, state, lang } = wallet;
  const path = usePathname();
  const params = useSearchParams();
  const continuation = path === '/library' ? params.get('continuation') : null;
  const [login, setLogin] = useState(false);
  useEffect(
    () =>
      onBillingPrompt((prompt) => {
        if (!user) setLogin(true);
        else void c.open(prompt);
      }),
    [user, c],
  );
  useEffect(() => {
    if (!user) return;
    const story = path.startsWith('/fiction/') || continuation;
    if (path.startsWith('/read/') || story)
      void c.open({
        trigger: 'low',
        action: story ? 'fiction.turn' : 'reading.assistant',
      });
  }, [user, c, path, continuation]);
  return (
    <Dialog
      open={state.visible || login}
      onOpenChange={(open) => {
        if (!open) {
          c.dismiss();
          setLogin(false);
        }
      }}
    >
      <DialogContent
        className="z-[300] max-h-[90dvh] overflow-y-auto rounded-2xl p-5 sm:max-w-xl"
        overlayClassName="z-[299]"
        aria-describedby={undefined}
      >
        <DialogTitle className="mb-4 pr-7">
          {lang.local(state.snapshot?.wall?.title) || lang.title}
        </DialogTitle>
        {login ? <SignIn /> : <WalletContent {...wallet} />}
      </DialogContent>
    </Dialog>
  );
}

function SignIn() {
  const { say } = billingText(useI18n().locale);
  return (
    <div className="grid justify-items-start gap-4 rounded-xl bg-card p-5">
      <p>
        {say(
          '登录后可以查看余额、获取积分并管理会员。',
          'Sign in to check your credits and manage your membership.',
        )}
      </p>
      <Button asChild>
        <Link href="/login?returnTo=%2Fme%2Fbilling">{say('登录', 'Sign in')}</Link>
      </Button>
    </div>
  );
}

export function BillingPage() {
  const wallet = useWallet();
  const { c, user, lang, state } = wallet;
  const started = useRef<BillingController | null>(null);
  useEffect(() => {
    if (!user || started.current === c) return;
    started.current = c;
    const back = checkoutReturn();
    void c.open({ trigger: 'store' }, back?.status, back?.checkout?.receipt);
    if (back) window.history.replaceState(window.history.state, '', '/me/billing');
  }, [user, c]);
  return (
    <LibraryShell hideNavigation>
      <main className="profile-page">
        <PageHeading
          title={
            state.snapshot && !state.snapshot.enabled
              ? lang.say('我的订单', 'My orders')
              : lang.local(state.snapshot?.wall?.title) || lang.title
          }
          back="/me"
        />
        {user ? <WalletContent {...wallet} /> : <SignIn />}
      </main>
    </LibraryShell>
  );
}

function WalletContent({ c, state, lang, locale }: ReturnType<typeof useWallet>) {
  const { snapshot: d, tab, pending, active, notice, error, prompt } = state;
  const { say, credits, number, local } = lang;
  const orderText = orderDisplay(locale, lang);
  const { orders, order } = state;
  const [invite, setInvite] = useState('');
  const [copied, setCopied] = useState(false);
  const [copyError, setCopyError] = useState(false);
  const locked = !!pending;
  const selected = d?.offers.find((o) => o.sku === active);
  const planChange =
    selected?.kind === 'subscription' && d?.member && d.member.platform !== 'admin';
  const card = 'rounded-2xl border bg-card p-4';
  const row = 'flex items-center justify-between gap-3';
  const quiet = 'text-sm leading-relaxed text-muted-foreground';
  const offerPrice = (offer: NonNullable<typeof selected>) =>
    price(offer.mapping.amountMinor, offer.mapping.currency, locale) +
    lang.details(d!, offer).period;
  return (
    <div className="grid min-w-0 gap-4 pb-4 text-sm text-foreground">
      <div className={row}>
        <div
          role="status"
          className={cn('flex items-center gap-2', error ? 'text-destructive' : 'text-primary')}
        >
          {locked && <LoaderCircle size={16} className="animate-spin" />}
          {error ? lang.error(error) : notice ? lang.messages[notice] : local(d?.wall?.subtitle)}
        </div>
        <Button size="sm" variant="ghost" disabled={locked} onClick={() => void c.refresh()}>
          <RefreshCw size={16} />
          {say('刷新', 'Refresh')}
        </Button>
      </div>
      {d?.enabled && (
        <>
          {prompt.trigger === 'insufficient' && (
            <p>{say('可用积分不足，补充后可返回继续。', 'You need more credits to continue.')}</p>
          )}
          {prompt.trigger === 'membership' && (
            <p>{say('此功能需要会员。', 'Membership required.')}</p>
          )}
          <section className="grid gap-2 rounded-2xl bg-primary p-5 text-primary-foreground">
            <div className="flex items-center gap-2">
              <Wallet size={16} />
              {say('可用积分', 'Available credits')}
            </div>
            <strong className="text-4xl font-semibold tracking-tight tabular-nums">
              {number(d.wallet.available)}
            </strong>
            {!!lang.wallet(d) && <p>{lang.wallet(d)}</p>}
            {d.wallet.expiring.map((e, i) => (
              <p key={i}>
                {credits(e.amount)} · {say('到期 ', 'Expires ')}
                {lang.date(e.expiresAt)}
              </p>
            ))}
            {d.member && (
              <p className="mt-1 border-t border-current/20 pt-3">{lang.membership(d)}</p>
            )}
          </section>
          {d.member && d.member.platform !== 'web' && d.member.platform !== 'admin' && (
            <p className={quiet}>
              {say('请在原购买渠道管理订阅。', 'Manage your subscription where you purchased it.')}
            </p>
          )}
          <div className="flex flex-wrap gap-2">
            {d.portal && (
              <Button variant="secondary" disabled={locked} onClick={() => void c.manage()}>
                {say('管理付款与订阅', 'Manage billing')}
              </Button>
            )}
            {d.payments && (
              <Button variant="outline" disabled={locked} onClick={() => void c.restore()}>
                {say('同步订单', 'Sync purchases')}
              </Button>
            )}
          </div>
          <nav
            className="flex gap-1 overflow-x-auto rounded-xl bg-secondary p-1"
            aria-label={lang.title}
          >
            {(Object.keys(lang.tabs) as BillingTab[]).map((key) => (
              <button
                key={key}
                aria-pressed={tab === key}
                className={cn(
                  'min-h-10 flex-1 rounded-lg px-2 whitespace-nowrap',
                  key === tab && 'bg-card font-medium shadow-sm',
                )}
                onClick={() => c.setTab(key)}
              >
                {lang.tabs[key]}
              </button>
            ))}
          </nav>
          {tab === 'store' && (
            <>
              {!d.offers.length && (
                <p className={quiet}>{say('暂无可购买的商品。', 'No offers available.')}</p>
              )}
              <div
                className={cn(
                  'grid gap-2',
                  d.wall?.layout === 'cards' && d.offers.length > 1 && 'sm:grid-cols-2',
                )}
              >
                {d.offers.map((o) => {
                  const info = lang.details(d, o);
                  const checked = o.sku === active;
                  const compact = d.wall?.layout === 'compact';
                  return (
                    <button
                      type="button"
                      key={o.sku}
                      disabled={locked || !canBuy(d, o)}
                      aria-pressed={checked}
                      onClick={() => c.select(o.sku)}
                      className={cn(
                        card,
                        'grid content-start gap-2 text-left transition-colors',
                        compact && 'p-3',
                        checked
                          ? 'border-primary bg-accent ring-1 ring-primary'
                          : 'hover:border-primary/60',
                      )}
                    >
                      {info.badge && (
                        <span className="text-xs font-medium text-primary">{info.badge}</span>
                      )}
                      <span className={row}>
                        <strong className="text-base">{info.name}</strong>
                        {checked && <Check size={16} className="shrink-0 text-primary" />}
                      </span>
                      {!canBuy(d, o) && (
                        <span className={quiet}>
                          {d.member?.sku === o.sku
                            ? say('当前订阅', 'Current plan')
                            : say('此订阅无法换档到该方案', 'Plan change unavailable')}
                        </span>
                      )}
                      {info.reward && <span className="text-primary">{info.reward}</span>}
                      {info.description && (checked || !compact) && (
                        <span className={quiet}>{info.description}</span>
                      )}
                      <span className="font-medium">{offerPrice(o)}</span>
                    </button>
                  );
                })}
              </div>
              {selected && (
                <Button
                  size="lg"
                  disabled={
                    locked ||
                    !d.payments ||
                    !!(planChange && (d.member?.platform !== 'web' || !d.portal))
                  }
                  onClick={() => void c.checkout()}
                >
                  {planChange
                    ? say('前往管理订阅', 'Change plan')
                    : (local(d.wall?.cta) || say('继续支付', 'Checkout')) +
                      ' · ' +
                      offerPrice(selected)}
                </Button>
              )}
              {!d.payments && (
                <p className={quiet}>
                  {say('商店暂时无法付款。', 'Store payments are currently unavailable.')}
                </p>
              )}
              {selected?.kind === 'subscription' && (
                <p className={quiet}>
                  {say(
                    '订阅自动续期，可在订阅管理中取消。',
                    'Subscriptions renew automatically until canceled in billing settings.',
                  )}
                </p>
              )}
              <div className="flex justify-center gap-5 text-muted-foreground underline underline-offset-4">
                <Link href="/terms">{say('服务条款', 'Terms of use')}</Link>
                <Link href="/privacy">{say('隐私政策', 'Privacy')}</Link>
              </div>
            </>
          )}
          {tab === 'tasks' && (
            <>
              <section className={cn(card, 'grid gap-2')}>
                <strong>
                  {say('奖励积分', 'Reward credits')} · {number(d.wallet.reward)}
                </strong>
                <p className={quiet}>
                  {say(
                    '全部兑换成永久积分后即可使用。',
                    'Redeem all rewards as permanent credits before spending them.',
                  )}
                </p>
                <Button
                  disabled={locked || !d.wallet.reward}
                  onClick={() => void c.redeem('exchange')}
                >
                  {say('全部兑换', 'Redeem all')}
                </Button>
              </section>
              {d.tasks.map((t) => (
                <section key={t.id} className={cn(card, 'grid gap-2')}>
                  <div className={row}>
                    <strong>{local(t.name)}</strong>
                    <span className="text-primary">+{credits(t.credits)}</span>
                  </div>
                  <p className={quiet}>{lang.taskInfo(t)}</p>
                  <div className={row}>
                    <span>
                      {t.progress} / {t.goal}
                    </span>
                    <Button
                      disabled={locked || !t.claimable}
                      size="sm"
                      onClick={() => void c.redeem('claim', t.id)}
                    >
                      {say('领取', 'Claim')}
                    </Button>
                  </div>
                </section>
              ))}

              <section className={cn(card, 'grid gap-3')}>
                <strong>{say('邀请好友', 'Invite friends')}</strong>
                {d.inviteCode && (
                  <div className={row}>
                    <span className="select-all font-mono text-base break-all">{d.inviteCode}</span>
                    <Button
                      size="sm"
                      variant="secondary"
                      onClick={async () => {
                        try {
                          await navigator.clipboard.writeText(d.inviteCode);
                          setCopied(true);
                          setCopyError(false);
                        } catch (err) {
                          console.error('[billing] clipboard', err);
                          setCopyError(true);
                        }
                      }}
                    >
                      <Copy size={14} />
                      {copied ? say('已复制', 'Copied') : say('复制', 'Copy')}
                    </Button>
                  </div>
                )}
                {copyError && (
                  <p role="alert">
                    {say('请选中邀请码手动复制。', 'Select and copy the code manually.')}
                  </p>
                )}
                {!d.invited && (
                  <form
                    className="flex gap-2"
                    onSubmit={(event) => {
                      event.preventDefault();
                      if (!locked && invite.trim()) void c.redeem('invite', invite);
                    }}
                  >
                    <Input
                      aria-label={say('好友邀请码', 'Friend’s invite code')}
                      placeholder={say('好友邀请码', 'Friend’s invite code')}
                      value={invite}
                      autoComplete="off"
                      disabled={locked}
                      onChange={(e) => setInvite(e.target.value)}
                    />
                    <Button type="submit" variant="secondary" disabled={locked || !invite.trim()}>
                      {say('绑定', 'Apply')}
                    </Button>
                  </form>
                )}
              </section>
            </>
          )}
          {tab === 'history' && (
            <section className={cn(card, 'divide-y')}>
              {!d.entries.length && (
                <p className={quiet}>{say('暂无积分记录。', 'No activity yet.')}</p>
              )}
              {d.entries.map((e) => (
                <div key={e.id} className={cn(row, 'py-3')}>
                  <div>
                    <p className="font-medium">{lang.entry(d, e)}</p>
                    <time dateTime={e.at} className={quiet}>
                      {lang.date(e.at)}
                    </time>
                  </div>
                  <strong className={cn('tabular-nums', e.amount > 0 && 'text-primary')}>
                    {e.amount > 0 ? '+' : ''}
                    {number(e.amount)}
                  </strong>
                </div>
              ))}
              {d.cursor && (
                <Button
                  variant="ghost"
                  className="w-full"
                  disabled={locked}
                  onClick={() => void c.more()}
                >
                  {say('查看更多', 'Show more')}
                </Button>
              )}
            </section>
          )}
          {tab === 'rates' && (
            <section className={cn(card, 'divide-y')}>
              {lang.rates(d).map((a) => (
                <div key={a.id} className={cn(row, 'py-3')}>
                  <div>
                    <strong>{a.name}</strong>
                    <p className={quiet}>{a.detail}</p>
                  </div>
                  <Button variant="link" disabled={locked} onClick={() => void c.showOffers(a.id)}>
                    {say('查看方案', 'See offers')}
                  </Button>
                </div>
              ))}
            </section>
          )}
        </>
      )}
      {d && !d.enabled && d.member && (
        <section className={cn(card, 'grid gap-2')}>
          <strong>{lang.membership(d)}</strong>
          {d.portal ? (
            <Button disabled={locked} onClick={() => void c.manage()}>
              {say('管理付款与订阅', 'Manage billing')}
            </Button>
          ) : (
            d.member.platform !== 'admin' && (
              <p className={quiet}>
                {say(
                  '请在原购买渠道管理订阅。',
                  'Manage your subscription where you purchased it.',
                )}
              </p>
            )
          )}
        </section>
      )}
      {tab === 'orders' &&
        (order ? (
          <>
            <Button variant="secondary" disabled={locked} onClick={() => c.orderList()}>
              {say('返回订单列表', 'Back to orders')}
            </Button>
            {orderText.groups(order).map((group, index) => (
              <section key={index} className={cn(card, 'grid gap-2 break-words')}>
                <strong>{group.title}</strong>
                {group.lines.map((line, i) => (
                  <p key={i} className={cn(quiet, '[overflow-wrap:anywhere]')}>
                    {line}
                  </p>
                ))}
              </section>
            ))}
          </>
        ) : (
          <>
            {!locked && !orders?.items.length && (
              <p className={quiet}>{say('暂无订单。', 'No orders yet.')}</p>
            )}
            {orders?.items.map((o) => {
              const summary = orderText.summary(o);
              return (
                <button
                  type="button"
                  key={o.id}
                  disabled={locked}
                  onClick={() => void c.orders(o.id)}
                  className={cn(card, 'grid gap-2 text-left hover:border-primary')}
                >
                  <span className={row}>
                    <strong>{summary.title}</strong>
                    <span className="text-primary">{summary.status}</span>
                  </span>
                  <span className={quiet}>{summary.subtitle}</span>
                  <span className={row}>
                    <span>{summary.amount}</span>
                    <span className="shrink-0 text-primary">{say('订单详情', 'View order')} ›</span>
                  </span>
                </button>
              );
            })}
            {orders?.nextCursor && (
              <Button
                variant="secondary"
                disabled={locked}
                onClick={() => void c.orders(undefined, orders.nextCursor)}
              >
                {say('查看更多', 'Show more')}
              </Button>
            )}
          </>
        ))}
    </div>
  );
}
