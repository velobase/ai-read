import { appName } from '../i18n';
import {
  createContext,
  useContext,
  useEffect,
  useMemo,
  useState,
  useSyncExternalStore,
  type ReactNode,
} from 'react';
import {
  ActivityIndicator,
  Alert,
  AppState,
  KeyboardAvoidingView,
  Linking,
  Modal,
  Platform,
  Pressable,
  ScrollView,
  Share,
  Text,
  TextInput,
  View,
} from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import {
  billingText,
  canBuy,
  type BillingController,
  type BillingTab,
} from '@/api-client/billing-client';
import { amountLabel, orderDisplay } from '@/api-client/order-display';
import { onBillingPrompt, openBilling } from '@/api-client/billing-events';
import { useAccount } from '../adapters/account';
import { nativeBilling } from '../../modules/bypage-billing';
import { mobileBilling } from '../adapters/billing';
import { guestPurchases, platform } from '../adapters/billing-identity';
import { apiOrigin } from '../adapters/server-origin';
import { useApp } from '../context';
import { Button, Chip, IconButton, MenuRow } from './ui';

const Wallet = createContext<BillingController | null>(null);

export function BillingHost({ children, screen }: { children: ReactNode; screen: string }) {
  const account = useAccount();
  const user = account.session?.user.id;
  const controller = useMemo(() => mobileBilling(account.revision, user), [account.revision, user]);
  const ready = !!account.origin && !account.busy && !account.loading;
  useEffect(() => {
    if (!ready || !nativeBilling) return;
    const recover = () => void controller.recover();
    const updates = nativeBilling.addListener('onStoreUpdate', recover);
    const resume = AppState.addEventListener('change', (state) => {
      if (state === 'active') recover();
    });
    recover();
    return () => {
      updates.remove();
      resume.remove();
    };
  }, [controller, ready]);
  useEffect(() => {
    if (!ready) return;
    return onBillingPrompt((prompt) => void controller.open(prompt));
  }, [controller, ready]);
  useEffect(() => {
    if (!ready) return;
    if (screen === 'profile') void controller.peek();
    const story = screen === 'continuation_reader' || screen === 'fiction_reader';
    if (screen === 'reader' || story)
      void controller.open({
        trigger: 'low',
        action: story ? 'fiction.turn' : 'reading.assistant',
      });
  }, [controller, ready, screen]);
  return (
    <Wallet.Provider value={controller}>
      {children}
      {ready && <BillingModal key={account.revision} controller={controller} />}
    </Wallet.Provider>
  );
}

export function BillingEntry() {
  const controller = useContext(Wallet)!;
  const { snapshot: d, orders } = useSyncExternalStore(controller.subscribe, controller.get);
  const { preferences, colors } = useApp();
  const { title, credits, say } = billingText(preferences.locale);
  if (!d || (!d.enabled && !orders?.items.length && !d.member)) return null;
  return (
    <View style={{ borderRadius: 16, paddingHorizontal: 16, backgroundColor: colors.surface }}>
      <MenuRow
        icon="wallet-outline"
        label={d.enabled ? title : say('我的订单', 'My orders')}
        value={d.enabled ? credits(d.wallet.available) : undefined}
        last
        onPress={() => openBilling()}
      />
    </View>
  );
}

function BillingModal({ controller: c }: { controller: BillingController }) {
  const { visible, pending, snapshot: d } = useSyncExternalStore(c.subscribe, c.get);
  const { preferences, colors } = useApp();
  const { title, say, local } = billingText(preferences.locale);
  useEffect(() => c.watchOffers(), [c, d, pending, visible]);
  useEffect(() => {
    if (!visible) return;
    const listener = AppState.addEventListener('change', (state) => {
      if (state === 'active' && c.get().visible) void c.refresh();
    });
    return () => listener.remove();
  }, [visible, c]);
  if (!visible) return null;
  return (
    <Modal
      visible
      presentationStyle="pageSheet"
      animationType="slide"
      onRequestClose={() => c.dismiss()}
    >
      <SafeAreaView
        style={{ flex: 1, backgroundColor: colors.background }}
        edges={['top', 'bottom', 'left', 'right']}
      >
        <View
          style={{
            paddingHorizontal: 12,
            paddingVertical: 6,
            flexDirection: 'row',
            alignItems: 'center',
          }}
        >
          <IconButton icon="close" label={say('关闭', 'Close')} onPress={() => c.dismiss()} />
          <Text
            accessibilityRole="header"
            style={{
              flex: 1,
              textAlign: 'center',
              fontWeight: '600',
              fontSize: 18,
              color: colors.ink,
            }}
          >
            {d && !d.enabled ? say('我的订单', 'My orders') : local(d?.wall?.title) || title}
          </Text>
          <IconButton
            icon="refresh-outline"
            label={say('刷新', 'Refresh')}
            disabled={!!pending}
            onPress={() => void c.refresh()}
          />
        </View>
        <KeyboardAvoidingView
          style={{ flex: 1 }}
          behavior={Platform.OS === 'ios' ? 'padding' : undefined}
        >
          <WalletContent controller={c} />
        </KeyboardAvoidingView>
      </SafeAreaView>
    </Modal>
  );
}

function WalletContent({ controller: c }: { controller: BillingController }) {
  const { preferences, colors, openAccount } = useApp();
  const account = useAccount();
  const user = account.session?.user;
  const {
    snapshot: d,
    orders,
    order,
    pending,
    error,
    notice,
    active,
    prices,
    tab,
    prompt,
  } = useSyncExternalStore(c.subscribe, c.get);
  const lang = billingText(preferences.locale);
  const orderText = orderDisplay(preferences.locale, lang);
  const { say, local, number, credits } = lang;
  const [invite, setInvite] = useState('');
  const locked = !!pending;
  const quiet = { color: colors.muted, fontSize: 14, lineHeight: 21 };
  const heading = { color: colors.ink, fontSize: 17, fontWeight: '600' as const };
  const card = { backgroundColor: colors.surface, padding: 16, borderRadius: 16, gap: 8 };
  const row = {
    flexDirection: 'row' as const,
    alignItems: 'center' as const,
    justifyContent: 'space-between' as const,
    gap: 10,
  };
  const selected = d?.offers.find((o) => o.sku === active);
  const guest = user ? guestPurchases(user.id)[0] : undefined;
  const signIn = () => {
    c.dismiss();
    openAccount();
  };
  const confirmLink = () => {
    if (!user || !guest) return;
    Alert.alert(
      say('关联游客购买', 'Link guest purchases'),
      say('将此设备的游客购买关联到 ', 'Link guest purchases on this device to ') +
        user.email +
        say(
          '？仅转移付费权益和未用的购买余额，故事和续写存档仍归游客身份。关联后无法撤回。',
          '? Only paid benefits and unused purchased credits transfer. Story saves and continuations stay with the guest identity. This cannot be undone.',
        ),
      [
        { text: say('取消', 'Cancel'), style: 'cancel' },
        {
          text: say('确认关联', 'Link'),
          onPress: () => {
            if (guestPurchases(user.id)[0] === guest) void c.redeem('linkGuest', guest);
          },
        },
      ],
    );
  };
  const open = (path: string) =>
    void Linking.openURL(apiOrigin + path).catch((error) => console.error('[billing] link', error));
  return (
    <>
      {(error || notice || locked) && (
        <View
          style={{
            ...row,
            paddingVertical: 8,
            paddingHorizontal: 20,
            backgroundColor: colors.soft,
          }}
        >
          {locked && <ActivityIndicator color={colors.accent} />}
          <Text
            accessibilityLiveRegion="polite"
            style={{ ...quiet, flex: 1, color: error ? colors.error : colors.accent }}
          >
            {error
              ? lang.error(error)
              : notice
                ? lang.messages[notice]
                : say('处理中…', 'Working…')}
          </Text>
        </View>
      )}
      <ScrollView
        keyboardShouldPersistTaps="handled"
        contentContainerStyle={{
          paddingHorizontal: 18,
          paddingTop: 8,
          paddingBottom: 40,
          width: '100%',
          maxWidth: 680,
          alignSelf: 'center',
          gap: 14,
        }}
      >
        {d?.enabled && (
          <>
            {!!local(d.wall?.subtitle) && <Text style={quiet}>{local(d.wall?.subtitle)}</Text>}
            {prompt.trigger === 'insufficient' && (
              <Text style={quiet}>
                {say('可用积分不足，补充后可返回继续。', 'You need more credits to continue.')}
              </Text>
            )}
            {prompt.trigger === 'membership' && (
              <Text style={quiet}>{say('此功能需要会员。', 'Membership required.')}</Text>
            )}
            <View style={{ ...card, backgroundColor: colors.accent, padding: 20 }}>
              <Text style={{ color: colors.background }}>
                {user
                  ? say('可用积分', 'Available credits')
                  : say('游客积分 · 仅此设备', 'Guest credits · This device')}
              </Text>
              <Text style={{ fontSize: 38, fontWeight: '600', color: colors.background }}>
                {number(d.wallet.available)}
              </Text>
              {!!lang.wallet(d) && (
                <Text style={{ color: colors.background }}>{lang.wallet(d)}</Text>
              )}
              {d.wallet.expiring.map((e, i) => (
                <Text key={i} style={{ color: colors.background }}>
                  {credits(e.amount)} · {say('到期 ', 'Expires ')}
                  {lang.date(e.expiresAt)}
                </Text>
              ))}
              {!!d.member && (
                <Text style={{ color: colors.background, lineHeight: 22 }}>
                  {lang.membership(d)}
                </Text>
              )}
            </View>
            {d.member &&
              (d.member.platform === platform ? (
                <Button secondary disabled={locked} onPress={() => void c.manage()}>
                  {say('管理订阅', 'Manage subscription')}
                </Button>
              ) : (
                <Text style={quiet}>
                  {say(
                    '请在原购买渠道管理订阅。',
                    'Manage your subscription where you purchased it.',
                  )}
                </Text>
              ))}
            {!!guest && (
              <Button secondary disabled={locked} onPress={confirmLink}>
                {say('关联此设备的游客购买', 'Link guest purchases on this device')}
              </Button>
            )}
            <ScrollView
              horizontal
              showsHorizontalScrollIndicator={false}
              contentContainerStyle={{ gap: 4 }}
            >
              {(Object.keys(lang.tabs) as BillingTab[]).map((key) => (
                <Chip key={key} active={key === tab} onPress={() => c.setTab(key)}>
                  {lang.tabs[key]}
                </Chip>
              ))}
            </ScrollView>
            {tab === 'store' && (
              <>
                {!d.offers.length && (
                  <Text style={quiet}>{say('暂无可购买的商品。', 'No offers available.')}</Text>
                )}
                {!d.payments && d.offers.length > 0 && (
                  <Text style={quiet}>
                    {say(
                      '以下为参考价，暂未开放购买。实际价格以应用商店为准。',
                      'Reference prices only. Purchases are not open yet. Your app store sets the final price.',
                    )}
                  </Text>
                )}
                {d.offers.map((o) => {
                  const info = lang.details(d, o);
                  const selected = o.sku === active;
                  const layout = d.wall?.layout;
                  return (
                    <Pressable
                      key={o.sku}
                      disabled={locked || !prices[o.sku] || !canBuy(d, o)}
                      accessibilityRole="radio"
                      accessibilityState={{
                        selected,
                        disabled: locked || !prices[o.sku] || !canBuy(d, o),
                      }}
                      onPress={() => c.select(o.sku)}
                      style={{
                        ...card,
                        padding: layout === 'compact' ? 10 : 16,
                        borderWidth: 1.5,
                        borderColor: selected ? colors.accent : colors.border,
                        borderRadius: layout === 'list' ? 6 : 16,
                      }}
                    >
                      {!!info.badge && (
                        <Text style={{ color: colors.accent, fontWeight: '600' }}>
                          {info.badge}
                        </Text>
                      )}
                      <View style={row}>
                        <Text style={{ ...heading, flex: 1 }}>{info.name}</Text>
                        <Text style={heading}>
                          {!d.payments
                            ? amountLabel(
                                o.mapping.amountMinor,
                                o.mapping.currency,
                                preferences.locale,
                              ) + info.period
                            : prices[o.sku]
                              ? prices[o.sku] + info.period
                              : say('暂无报价', 'Unavailable')}
                        </Text>
                      </View>
                      {!canBuy(d, o) && (
                        <Text style={quiet}>
                          {d.member?.sku === o.sku
                            ? say('当前订阅', 'Current plan')
                            : say('此订阅无法换档到该方案', 'Plan change unavailable')}
                        </Text>
                      )}
                      {!!info.reward && <Text style={{ color: colors.accent }}>{info.reward}</Text>}
                      {!!info.description && (selected || layout !== 'compact') && (
                        <Text style={quiet}>{info.description}</Text>
                      )}
                    </Pressable>
                  );
                })}
                {selected?.kind === 'subscription' && (
                  <Text style={quiet}>
                    {say(
                      '订阅自动续期，费用由应用商店收取。可在商店账户中管理续订和取消。',
                      'Subscriptions renew automatically through your app store. Manage or cancel in your store account.',
                    )}
                  </Text>
                )}
                {d.payments && selected && (
                  <Button
                    disabled={locked || !d.payments || !prices[active]}
                    busy={pending === 'checkout'}
                    onPress={() => void c.checkout()}
                  >
                    {(d.member && d.member.platform !== 'admin' && selected.kind === 'subscription'
                      ? say('换档', 'Change plan')
                      : local(d.wall?.cta) || say('购买', 'Buy')) +
                      (prices[active]
                        ? ' · ' + prices[active] + lang.details(d, selected).period
                        : '')}
                  </Button>
                )}
                {d.payments && (
                  <Button secondary disabled={locked} onPress={() => void c.restore()}>
                    {say('恢复购买', 'Restore purchases')}
                  </Button>
                )}
                {!user && (
                  <Button secondary disabled={locked} onPress={signIn}>
                    {say('登录并关联游客购买', 'Sign in to link guest purchases')}
                  </Button>
                )}
                <View style={row}>
                  <Chip active={false} onPress={() => open('/terms')}>
                    {say('服务条款', 'Terms of use')}
                  </Chip>
                  <Chip active={false} onPress={() => open('/privacy')}>
                    {say('隐私政策', 'Privacy')}
                  </Chip>
                </View>
              </>
            )}
            {tab === 'tasks' &&
              (!user ? (
                <Button disabled={locked} onPress={signIn}>
                  {say('登录后领取奖励', 'Sign in for rewards')}
                </Button>
              ) : (
                <>
                  <View style={card}>
                    <Text style={heading}>
                      {say('奖励积分', 'Reward credits')} · {number(d.wallet.reward)}
                    </Text>
                    <Text style={quiet}>
                      {say(
                        '全部兑换成永久积分后即可使用。',
                        'Redeem all rewards as permanent credits before spending them.',
                      )}
                    </Text>
                    <Button
                      disabled={locked || !d.wallet.reward}
                      onPress={() => void c.redeem('exchange')}
                    >
                      {say('全部兑换', 'Redeem all')}
                    </Button>
                  </View>
                  {d.tasks.map((task) => (
                    <View key={task.id} style={card}>
                      <View style={row}>
                        <Text style={{ ...heading, flex: 1 }}>{local(task.name)}</Text>
                        <Text style={{ color: colors.accent }}>+{credits(task.credits)}</Text>
                      </View>
                      <Text style={quiet}>{lang.taskInfo(task)}</Text>
                      <View style={row}>
                        <Text style={quiet}>
                          {task.progress} / {task.goal}
                        </Text>
                        <Button
                          secondary
                          disabled={locked || !task.claimable}
                          onPress={() => void c.redeem('claim', task.id)}
                        >
                          {say('领取', 'Claim')}
                        </Button>
                      </View>
                    </View>
                  ))}

                  <View style={card}>
                    <Text style={heading}>{say('邀请好友', 'Invite friends')}</Text>
                    {!!d.inviteCode && (
                      <>
                        <Text selectable style={{ ...heading, color: colors.accent }}>
                          {d.inviteCode}
                        </Text>
                        <Button
                          secondary
                          onPress={() =>
                            void Share.share({
                              message:
                                say(
                                  `来${appName('zh-CN')}和我一起读书，邀请码 `,
                                  `Read with me on ${appName('en')}. Invite code `,
                                ) +
                                d.inviteCode +
                                ' · ' +
                                apiOrigin,
                            }).catch((err) => console.error('[billing] share', err))
                          }
                        >
                          {say('分享邀请码', 'Share invite code')}
                        </Button>
                      </>
                    )}
                    {!d.invited && (
                      <View style={row}>
                        <TextInput
                          style={{
                            color: colors.ink,
                            flex: 1,
                            backgroundColor: colors.soft,
                            borderRadius: 12,
                            padding: 12,
                            fontSize: 16,
                          }}
                          placeholderTextColor={colors.muted}
                          accessibilityLabel={say('好友邀请码', 'Friend’s invite code')}
                          placeholder={say('好友邀请码', 'Friend’s invite code')}
                          autoCorrect={false}
                          autoCapitalize="none"
                          value={invite}
                          onChangeText={setInvite}
                          editable={!locked}
                        />
                        <Button
                          secondary
                          disabled={locked || !invite.trim()}
                          onPress={() => void c.redeem('invite', invite)}
                        >
                          {say('绑定', 'Apply')}
                        </Button>
                      </View>
                    )}
                  </View>
                </>
              ))}
            {tab === 'history' && (
              <>
                {!d.entries.length && (
                  <Text style={quiet}>{say('暂无积分记录。', 'No activity yet.')}</Text>
                )}
                {d.entries.map((e) => (
                  <View key={e.id} style={{ ...row, paddingVertical: 6 }}>
                    <View style={{ flex: 1 }}>
                      <Text style={heading}>{lang.entry(d, e)}</Text>
                      <Text style={quiet}>{lang.date(e.at)}</Text>
                    </View>
                    <Text style={{ ...heading, color: e.amount > 0 ? colors.accent : colors.ink }}>
                      {e.amount > 0 ? '+' : ''}
                      {number(e.amount)}
                    </Text>
                  </View>
                ))}
                {!!d.cursor && (
                  <Button secondary disabled={locked} onPress={() => void c.more()}>
                    {say('查看更多', 'Show more')}
                  </Button>
                )}
              </>
            )}
            {tab === 'rates' &&
              lang.rates(d).map((a) => (
                <View key={a.id} style={card}>
                  <View style={row}>
                    <Text style={{ ...heading, flex: 1 }}>{a.name}</Text>
                    <Chip active disabled={locked} onPress={() => void c.showOffers(a.id)}>
                      {say('查看方案', 'See offers')}
                    </Chip>
                  </View>
                  <Text style={quiet}>{a.detail}</Text>
                </View>
              ))}
          </>
        )}
        {d && !d.enabled && d.member && (
          <View style={card}>
            <Text style={heading}>{lang.membership(d)}</Text>
            {d.member.platform === platform ? (
              <Button secondary disabled={locked} onPress={() => void c.manage()}>
                {say('管理订阅', 'Manage subscription')}
              </Button>
            ) : (
              d.member.platform !== 'admin' && (
                <Text style={quiet}>
                  {say(
                    '请在原购买渠道管理订阅。',
                    'Manage your subscription where you purchased it.',
                  )}
                </Text>
              )
            )}
          </View>
        )}
        {tab === 'orders' &&
          (order ? (
            <>
              <Button secondary disabled={locked} onPress={() => c.orderList()}>
                {say('返回订单列表', 'Back to orders')}
              </Button>
              {orderText.groups(order).map((group, index) => (
                <View key={index} style={card}>
                  <Text style={heading}>{group.title}</Text>
                  {group.lines.map((line, i) => (
                    <Text selectable key={i} style={quiet}>
                      {line}
                    </Text>
                  ))}
                </View>
              ))}
            </>
          ) : (
            <>
              {!locked && !orders?.items.length && (
                <Text style={quiet}>{say('暂无订单。', 'No orders yet.')}</Text>
              )}
              {orders?.items.map((o) => {
                const summary = orderText.summary(o);
                return (
                  <Pressable
                    key={o.id}
                    accessibilityRole="button"
                    disabled={locked}
                    onPress={() => void c.orders(o.id)}
                    style={card}
                  >
                    <View style={row}>
                      <Text style={{ ...heading, flex: 1 }}>{summary.title}</Text>
                      <Text style={{ color: colors.accent }}>{summary.status}</Text>
                    </View>
                    <Text style={quiet}>{summary.subtitle}</Text>
                    <Text style={{ color: colors.ink }}>{summary.amount}</Text>
                    <Text style={{ color: colors.accent }}>{say('订单详情', 'View order')} ›</Text>
                  </Pressable>
                );
              })}
              {!!orders?.nextCursor && (
                <Button
                  secondary
                  disabled={locked}
                  onPress={() => void c.orders(undefined, orders.nextCursor)}
                >
                  {say('查看更多', 'Show more')}
                </Button>
              )}
            </>
          ))}
      </ScrollView>
    </>
  );
}
