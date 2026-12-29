import { MAX_DAYS } from '@/lib/billing-constraints';
import type { Benefit, BillingConfig, BillingProduct, Limit, Mapping } from '@/api-client/billing';
import { Plus, Trash2 } from 'lucide-react';
import { useAdminLanguage } from '../admin-language';
import {
  Check,
  Field,
  Multi,
  Num,
  Rows,
  Section,
  Select,
  Localized,
  caption,
  emptyCopy,
  fields,
  platforms,
  type Editor,
} from './controls';

export const noLimit = (): Limit => ({ firstPurchase: false, times: 0, days: 0 });

export function Limits({ title, value, change }: { title: string } & Editor<Limit>) {
  const t = useAdminLanguage();
  const field = fields(value, change);
  return (
    <fieldset className="b-stack b-box">
      <legend>{title}</legend>
      <div className="b-grid">
        <Check label={t('仅首购', 'First purchase only')} {...field('firstPurchase')} />
        <Num label={t('次数上限', 'Max uses')} {...field('times')} />
        <Num label={t('统计周期（天）', 'Window in days')} max={MAX_DAYS} {...field('days')} />
      </div>
      <p className="admin-note">
        {t(
          '次数填 0 表示不限次数，周期填 0 表示累计计算。',
          '0 uses means no cap. A 0-day window covers all time.',
        )}
      </p>
    </fieldset>
  );
}
function Bindings({
  currency,
  value,
  change,
  subscription,
  registered,
}: Editor<Mapping[]> & { currency: string; subscription: boolean; registered?: Mapping[] }) {
  const t = useAdminLanguage();
  function add() {
    const platform = platforms.find(([id]) => !value.some((m) => m.platform === id))?.[0] ?? 'web';
    change([
      ...value,
      {
        platform,
        enabled: false,
        productId: '',
        basePlan: '',
        minBuild: 0,
        maxBuild: 0,
        currency,
        amountMinor: 0,
      },
    ]);
  }
  return (
    <Section
      title={t('销售渠道与价格', 'Store mappings & prices')}
      hint={t(
        '同端不同商品 ID 的构建号范围不可重叠，0 表示不限。iOS 填 App Store Connect 商品 ID，Android 填 Google Play 商品 ID 并为订阅填写基础方案，Web 填 Stripe price_ ID。币种为三位大写代码，按商店真实价格填写最小单位，如 9.99 USD 填 999。',
        'Use distinct IDs and non-overlapping build ranges. Use App Store Connect or Google Play product IDs, including the base plan for Play subscriptions. Use a Stripe price_ ID for Web. Enter the actual store price in minor units, e.g. 999 for USD 9.99.',
      )}
      actions={
        <button className="admin-button" onClick={add}>
          <Plus size={14} />
          {t('添加渠道', 'Add mapping')}
        </button>
      }
    >
      {value.map((m, i) => {
        const field = fields(m, (next) => change(value.map((v, j) => (i === j ? next : v))));
        const fixed =
          registered?.some(
            (prior) =>
              prior.platform === m.platform &&
              prior.productId === m.productId &&
              prior.basePlan === m.basePlan,
          ) &&
          value.filter((other) => other.platform === m.platform && other.productId === m.productId)
            .length === 1;
        const name = platforms.find(([id]) => id === m.platform)?.[1];
        return (
          <div className="b-box b-stack" key={i}>
            <div className="admin-actions">
              <b className="mr-auto">
                {name} · {m.productId || t('待绑定', 'Unbound')}
              </b>
              <Check label={t('在本渠道上架', 'List on this platform')} {...field('enabled')} />
              <button
                className="admin-button admin-danger admin-icon"
                disabled={fixed}
                title={t('移除渠道', 'Remove mapping')}
                aria-label={t('移除渠道', 'Remove mapping')}
                onClick={() => {
                  if (
                    window.confirm(t('从草稿移除此渠道？', 'Remove this mapping from the draft?'))
                  )
                    change(value.filter((_, j) => i !== j));
                }}
              >
                <Trash2 size={14} />
              </button>
            </div>
            <div className="b-grid">
              <Select
                label={t('平台', 'Platform')}
                choices={platforms}
                disabled={fixed}
                value={m.platform}
                change={(platform) =>
                  change(
                    value.map((v, j) =>
                      i === j
                        ? { ...m, platform, basePlan: platform === 'android' ? m.basePlan : '' }
                        : v,
                    ),
                  )
                }
              />
              <Field
                label={
                  m.platform === 'web'
                    ? t('Stripe 价格 ID', 'Stripe price ID')
                    : m.platform === 'ios'
                      ? t('App Store 商品 ID', 'App Store product ID')
                      : t('Google Play 商品 ID', 'Google Play product ID')
                }
                mono
                disabled={fixed}
                {...field('productId')}
              />
              {m.platform === 'android' && subscription && (
                <Field
                  label={t('基础方案 ID', 'Base plan ID')}
                  mono
                  disabled={fixed}
                  {...field('basePlan')}
                />
              )}
              <Field label={t('币种', 'Currency')} {...field('currency')} />
              <Num
                label={t('价格（最小单位）', 'Price in minor units')}
                {...field('amountMinor')}
              />
              <Num label={t('最低构建号', 'Minimum build')} {...field('minBuild')} />
              <Num label={t('最高构建号', 'Maximum build')} {...field('maxBuild')} />
            </div>
          </div>
        );
      })}
      {!value.length && (
        <p className="admin-warning">
          {t(
            '没有渠道映射，用户无法购买。',
            'This item cannot be purchased without a store mapping.',
          )}
        </p>
      )}
    </Section>
  );
}

export function Catalog({ value, change, live }: Editor<BillingConfig> & { live: BillingConfig }) {
  const t = useAdminLanguage();
  const config = fields(value, change);
  function registered(p: BillingProduct) {
    if (value.products.filter((other) => other.sku === p.sku).length !== 1) return;
    return live.products.find((prior) => prior.sku === p.sku && prior.mappings.length);
  }
  const kind = (p: BillingProduct) =>
    p.kind === 'pack' ? t('积分包', 'Credit pack') : t('会员订阅', 'Subscription');
  return (
    <Rows
      {...config('products')}
      locked={(p) => !!registered(p)}
      title={t('商品与档位', 'Products & tiers')}
      hint={t(
        'SKU 是三端共享的标识。已发售的 SKU 请保留并停用。调整顺序会影响默认展示，修改会员权益请进入「权益矩阵」。',
        'Each SKU is shared across platforms. Disable previously sold SKUs to preserve them. Reordering affects the default display. Manage member benefits in Entitlements.',
      )}
      blank={(): BillingProduct => ({
        sku: '',
        kind: 'pack',
        enabled: false,
        period: 'once',
        rank: 0,
        group: '',
        changeTo: null,
        name: emptyCopy(),
        description: emptyCopy(),
        badge: emptyCopy(),
        credits: 0,
        bonus: 0,
        limit: noLimit(),
        bonusLimit: noLimit(),
        benefits: [],
        mappings: [],
      })}
      duplicate={(p) => ({
        ...p,
        sku: '',
        enabled: false,
        mappings: p.mappings.map((m) => ({ ...m, enabled: false, productId: '', basePlan: '' })),
      })}
      identify={(p) => ({ name: caption(p.name, t) || kind(p), id: p.sku, enabled: p.enabled })}
      render={(p, set) => {
        const field = fields(p, set);
        const prior = registered(p);
        const subscription = p.kind === 'subscription';
        const targets = value.products
          .filter(
            (x) =>
              x.kind === 'subscription' &&
              x !== p &&
              !!p.group &&
              x.group === p.group &&
              x.period === p.period &&
              x.rank !== p.rank,
          )
          .map((x) => [x.sku, caption(x.name, t) || x.sku] as const);
        return (
          <>
            {prior && (
              <p className="admin-note">
                {t(
                  '已登记的 SKU、类型、周期和渠道标识用于核对历史订单，已锁定。可通过下架或新增渠道调整销售。',
                  'Registered IDs, product type and period are locked for historical orders. Disable listings or add new mappings to make changes.',
                )}
              </p>
            )}
            <div className="b-grid">
              <Field label="SKU" disabled={!!prior} {...field('sku')} mono required />
              <Select<BillingProduct['kind']>
                label={t('商品类型', 'Product type')}
                value={p.kind}
                disabled={!!prior}
                choices={[
                  ['pack', t('积分包', 'Credit pack')],
                  ['subscription', t('会员订阅', 'Subscription')],
                ]}
                change={(kind) => {
                  if (
                    kind === 'pack' &&
                    !window.confirm(
                      t(
                        '改为积分包会清除档位、权益、换档和基础方案，继续吗？',
                        'Converting clears tier, benefit, plan change and base plan settings. Continue?',
                      ),
                    )
                  )
                    return;
                  set(
                    kind === 'subscription'
                      ? { ...p, kind, period: 'month', rank: 1 }
                      : {
                          ...p,
                          kind,
                          period: 'once',
                          group: '',
                          rank: 0,
                          changeTo: null,
                          benefits: [],
                          mappings: p.mappings.map((m) => ({ ...m, basePlan: '' })),
                        },
                  );
                }}
              />
              <Check label={t('启用商品', 'Enable product')} {...field('enabled')} />
              <Num
                label={
                  subscription ? t('每期积分', 'Credits per period') : t('基础积分', 'Base credits')
                }
                min={subscription ? 0 : 1}
                {...field('credits')}
              />
              <Num label={t('额外赠送积分', 'Bonus credits')} {...field('bonus')} />
            </div>
            {subscription && (
              <>
                <div className="b-grid">
                  <Select
                    label={t('订阅周期', 'Billing period')}
                    disabled={!!prior}
                    {...field('period')}
                    choices={[
                      ['month', t('月', 'Monthly')],
                      ['year', t('年', 'Yearly')],
                    ]}
                  />
                  <Field label={t('换档分组', 'Plan change group')} {...field('group')} />
                  <Num label={t('档位等级', 'Tier rank')} {...field('rank')} />
                </div>
                <Check
                  label={t('指定允许换到的套餐', 'Restrict plan changes')}
                  value={p.changeTo !== null}
                  change={(v) => field('changeTo').change(v ? [] : null)}
                />
                {p.changeTo !== null && (
                  <Multi
                    label={t('目标套餐', 'Eligible plans')}
                    hint={t(
                      '只能换到同组同周期的不同等级。开启限制后留空代表不可换档。',
                      'Choose another rank in the same group and period. Leave empty to block changes.',
                    )}
                    choices={targets}
                    value={p.changeTo}
                    change={field('changeTo').change}
                  />
                )}
              </>
            )}
            <Localized label={t('名称', 'Name')} {...field('name')} />
            <Localized label={t('描述', 'Description')} multiline {...field('description')} />
            <Localized label={t('角标', 'Badge')} {...field('badge')} />
            <Limits title={t('限购', 'Purchase limit')} {...field('limit')} />
            <Limits title={t('额外赠送条件', 'Bonus conditions')} {...field('bonusLimit')} />
            <Bindings
              {...field('mappings')}
              currency={value.currency}
              subscription={subscription}
              registered={prior?.mappings}
            />
          </>
        );
      }}
    />
  );
}

function Access({ value, change, action }: Editor<Benefit[]> & { action: string }) {
  const t = useAdminLanguage();
  const current = value.find((b) => b.action === action);
  const set = (item: Benefit) =>
    change(current ? value.map((v) => (v === current ? item : v)) : [...value, item]);
  return (
    <div className="b-stack">
      <Select<Benefit['access'] | 'default'>
        label={t('权限', 'Access')}
        value={current?.access ?? 'default'}
        choices={[
          ['default', t('沿用默认', 'Default')],
          ['deny', t('禁止', 'Deny')],
          ['allow', t('允许', 'Allow')],
          ['unlimited', t('无限使用', 'Unlimited')],
        ]}
        change={(access) =>
          access === 'default'
            ? change(value.filter((v) => v.action !== action))
            : set({
                action,
                access,
                discountPercent: access === 'allow' ? (current?.discountPercent ?? 0) : 0,
                quota: access === 'allow' ? (current?.quota ?? 0) : 0,
              })
        }
      />
      {current?.access === 'allow' && (
        <>
          <Num
            label={t('减免百分比', 'Discount %')}
            max={100}
            decimal
            value={current.discountPercent}
            change={(discountPercent) => set({ ...current, discountPercent })}
          />
          <Num
            label={t('每期免费额度', 'Quota per period')}
            value={current.quota}
            change={(quota) => set({ ...current, quota })}
          />
        </>
      )}
    </div>
  );
}
export function Matrix({ value, change }: Editor<BillingConfig>) {
  const t = useAdminLanguage();
  const plans = value.products
    .filter((p) => p.kind === 'subscription')
    .sort((a, b) => a.rank - b.rank);
  const ids = [
    ...new Set([
      ...value.actions.map((a) => a.id),
      ...plans.flatMap((p) => p.benefits.map((b) => b.action)),
    ]),
  ];
  return (
    <Section
      title={t('权益矩阵', 'Entitlements')}
      hint={t(
        '行是计费项目，列是会员档位。选择「允许」可设置每期免费额度和减免百分比，0 表示无对应赠送或减免。孤立的项目请切回默认后移除。',
        'Each row is an action and each column a tier. Allow lets you set a free quota and discount. Zero grants none. Reset missing actions to Default to remove their overrides.',
      )}
    >
      {plans.length && ids.length ? (
        <div className="b-scroll">
          <table className="b-table b-matrix">
            <thead>
              <tr>
                <th>{t('计费项目', 'Action')}</th>
                {plans.map((plan, i) => (
                  <th key={i}>
                    {caption(plan.name, t)}
                    <div className="admin-subtle">
                      {plan.sku} · #{plan.rank}
                    </div>
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {ids.map((id) => {
                const a = value.actions.find((x) => x.id === id);
                return (
                  <tr key={id}>
                    <th>
                      {a ? (
                        caption(a.name, t)
                      ) : (
                        <span className="admin-danger">{t('项目不存在', 'Missing action')}</span>
                      )}
                      <div className="admin-subtle">{id}</div>
                    </th>
                    {plans.map((p, i) => (
                      <td key={i}>
                        <Access
                          value={p.benefits}
                          action={id}
                          change={(benefits) =>
                            change({
                              ...value,
                              products: value.products.map((item) =>
                                item === p ? { ...p, benefits } : item,
                              ),
                            })
                          }
                        />
                      </td>
                    ))}
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      ) : (
        <div className="admin-empty">
          {t('请先添加会员订阅和计费项目。', 'Add a subscription and a billing action first.')}
        </div>
      )}
    </Section>
  );
}
