import 'server-only';
import { z } from 'zod';
import {
  credentialText,
  MAX_INTEGER,
  MAX_DAYS,
  MAX_HOURS,
  MAX_SECONDS,
  DAILY_WAIT_HOURS,
  billingUnits,
  maxGoal,
  needsExchangeRate,
  validModelRates,
  validActionRate,
} from '@/lib/billing-constraints';
import {
  mobileAIActions,
  type BillingConfig,
  type Copy,
  type Audience,
  type BillingProduct,
  type BillingAction,
  type Platform,
} from '@/api-client/billing';

export class BillingError extends Error {
  constructor(
    public code: string,
    message: string,
    public status = 400,
    public action = '',
    public issues?: string[],
  ) {
    super(message);
    this.name = 'BillingError';
  }
}
export function deny(message: string): never {
  throw new BillingError('invalid_configuration', message);
}

export function vertexProject() {
  return (
    process.env.VERTEX_AI_PROJECT_ID?.trim() || process.env.GOOGLE_VERTEX_PROJECT?.trim() || ''
  );
}

export function freeMobileAI(
  config: BillingConfig,
  platform: Platform,
  user: string,
  action: string,
) {
  return (
    (platform === 'ios' || platform === 'android') &&
    config.mobileAI[platform].free &&
    !!user &&
    !user.startsWith('guest:') &&
    mobileAIActions.includes(action)
  );
}
// JSONB rejects NUL and lone UTF-16 surrogates. Reject them during review.
const plainText = z
  .string()
  .refine((value) => !/[\u0000\uD800-\uDFFF]/u.test(value), '包含数据库不支持的字符')
  .refine((value) => !credentialText.test(value), '请勿在运营配置中填写凭据');
const id = plainText.regex(/^[A-Za-z0-9][a-zA-Z0-9._:-]{0,149}$/);
const word = plainText.trim().max(300);
const money = z.number().nonnegative().finite().max(MAX_INTEGER);
const n = z.int().min(0).max(MAX_INTEGER);
const days = n.max(MAX_DAYS);
const hours = n.max(MAX_HOURS);
const date = z.union([z.literal(''), z.iso.datetime({ offset: true })]);
const copy = z.strictObject({
  'zh-CN': plainText,
  en: plainText,
  ja: plainText.optional(),
  ko: plainText.optional(),
  'zh-TW': plainText.optional(),
});
const platform = z.enum(['web', 'ios', 'android']);
const platformSwitches = z.strictObject({
  ios: z.boolean(),
  android: z.boolean(),
  web: z.boolean(),
});
const mobileAI = z.strictObject({
  model: z.enum(['default', 'gcp-deepseek']),
  free: z.boolean(),
});
const trigger = z.enum(['store', 'manual', 'low', 'membership', 'insufficient']);
const limit = z
  .strictObject({ firstPurchase: z.boolean(), times: n, days })
  .refine((x) => !x.days || x.times > 0, '按天限购必须填写次数');
const currency = z.string().regex(/^[A-Z]{3}$/);
const versions = { minBuild: n, maxBuild: n };
const audience = z.strictObject({
  platforms: z.array(platform),
  countries: z.array(z.string().regex(/^[A-Z]{2}$/)),
  tags: z.array(word.min(1)),
  ...versions,
  customer: z.enum(['all', 'new', 'returning', 'member', 'nonmember', 'paid', 'unpaid']),
  newDays: days,
});
const range = { enabled: z.boolean(), audience, startsAt: date, endsAt: date };
const benefit = z.strictObject({
  action: id,
  access: z.enum(['allow', 'deny', 'unlimited']),
  discountPercent: z.number().min(0).max(100),
  quota: n,
});
const product = z.strictObject({
  sku: id,
  kind: z.enum(['pack', 'subscription']),
  name: copy,
  description: copy,
  badge: copy,
  enabled: z.boolean(),
  credits: n,
  period: z.enum(['once', 'month', 'year']),
  rank: n,
  group: word,
  changeTo: z.array(id).nullable(),
  benefits: z.array(benefit),
  limit,
  bonus: n,
  bonusLimit: limit,
  mappings: z.array(
    z.strictObject({
      platform,
      productId: id,
      basePlan: word,
      enabled: z.boolean(),
      ...versions,
      currency,
      amountMinor: n,
    }),
  ),
});
const schema = z.strictObject({
  enabled: z.boolean(),
  platforms: platformSwitches.optional(),
  mobileAI: z.strictObject({ ios: mobileAI, android: mobileAI }),
  deepseek: z.strictObject({
    model: word.regex(
      /^deepseek-ai\/deepseek-[a-z0-9.-]+-maas$/,
      '请输入 Vertex AI 的 DeepSeek 模型 ID',
    ),
    contextWindow: z.int().positive(),
    maxTokens: z.int().positive(),
    reasoningEffort: z.enum(['none', 'low', 'medium', 'high']),
  }),
  currency,
  firstPurchaseSeconds: n.max(MAX_SECONDS),
  firstPurchaseActions: z.array(id),
  welcome: n,
  guestWelcome: n,
  guestDaily: n,
  guestPerMinute: n,
  guestDailyPerIp: n,
  inviteDays: days,
  inviteTurns: n,
  inviteHours: hours,
  rewardImageCap: n,
  rewardMonthlyCap: n,
  rewardExpiryDays: days,
  sandbox: z.boolean(),
  sandboxAccounts: z.array(id),
  products: z.array(product),
  actions: z.array(
    z.strictObject({
      id,
      name: copy,
      unit: z.enum(['request', 'character', 'token', 'image', 'second']),
      price: n,
      per: n.positive(),
      enabled: z.boolean(),
      memberOnly: z.boolean(),
      freeCount: n,
      reserveCredits: n.optional(),
      guest: z.boolean(),
    }),
  ),
  models: z.array(
    z.strictObject({
      model: word.min(1),
      inputCost: money,
      outputCost: money,
      cacheCost: money,
      inputPrice: money,
      outputPrice: money,
      cachePrice: money,
      creditsPerUsd: money,
    }),
  ),
  tasks: z.array(
    z.strictObject({
      id,
      enabled: z.boolean(),
      name: copy,
      description: copy,
      event: z.enum([
        'checkin',
        'ending',
        'invite_join',
        'friend_join',
        'invite_qualified',
        'friend_qualified',
        'friend_paid',
        'turn',
        'image_shared',
      ]),
      credits: n.positive(),
      expiresDays: days,
      repeat: z.enum(['once', 'daily', 'each']),
      goal: n.positive(),
      waitHours: hours,
      limit: n,
      days,
      auto: z.boolean(),
    }),
  ),
  campaigns: z.array(
    z.strictObject({
      id,
      ...range,
      skus: z.array(id).min(1),
      bonus: n,
      bonusPercent: money.max(10000),
      limit,
      label: copy,
    }),
  ),
  walls: z.array(
    z.strictObject({
      id,
      ...range,
      triggers: z.array(trigger).min(1),
      actions: z.array(id),
      threshold: n,
      variants: z
        .array(
          z.strictObject({
            id,
            weight: n.positive(),
            title: copy,
            subtitle: copy,
            cta: copy,
            layout: z.enum(['cards', 'list', 'compact']),
            skus: z.array(id),
            preferred: word,
            recommended: word,
            maxItems: n,
          }),
        )
        .min(1),
    }),
  ),
});
function unique(label: string, items: string[]) {
  if (new Set(items).size !== items.length) deny(label + ' 不可重复');
}
function ranges(x: { minBuild: number; maxBuild: number }) {
  if (x.maxBuild && x.maxBuild < x.minBuild) deny('最高版本必须大于等于最低版本');
}
function identity(p: BillingProduct) {
  return [p.kind, p.period].join('/');
}
export function normalizeConfig(raw: BillingConfig): BillingConfig {
  const fallback = Boolean(raw.enabled);
  const platforms = raw.platforms
    ? {
        ios: Boolean(raw.platforms.ios),
        android: Boolean(raw.platforms.android),
        web: Boolean(raw.platforms.web),
      }
    : { ios: fallback, android: fallback, web: fallback };
  return {
    ...raw,
    platforms,
    mobileAI: raw.mobileAI ?? initialConfig.mobileAI,
    deepseek: raw.deepseek ?? initialConfig.deepseek,
    enabled: platforms.ios || platforms.android || platforms.web,
  };
}
export function validateConfig(raw: unknown, previous: BillingConfig): BillingConfig {
  const parsed = schema.safeParse(raw);
  if (!parsed.success)
    throw new BillingError(
      'invalid_configuration',
      '配置格式不正确',
      400,
      '',
      parsed.error.issues.map((i) => i.path.join('.') + ' ' + i.message),
    );
  const c = normalizeConfig(parsed.data as BillingConfig);
  if (
    Object.values(c.mobileAI).some((p) => p.free || p.model === 'gcp-deepseek') &&
    !vertexProject()
  )
    deny('启用 GCP DeepSeek 或移动端免费 AI 前，请在服务端配置 VERTEX_AI_PROJECT_ID。');
  for (const list of [c.tasks, c.actions, c.campaigns, c.walls])
    unique(
      'ID',
      list.map((x) => x.id),
    );
  unique(
    'SKU',
    c.products.map((p) => p.sku),
  );
  unique(
    '模型',
    c.models.map((m) => m.model),
  );
  const actions = new Set(c.actions.map((a) => a.id));
  for (const a of c.actions) {
    const units = billingUnits(a.id);
    if (!units.includes(a.unit)) deny(a.id + ' 仅支持 ' + units.join(' / ') + ' 计量');
    if (a.memberOnly && a.guest) deny(a.id + ' 仅会员可用和允许访客不能同时启用');
    if (a.unit === 'token') {
      if (a.enabled && !a.reserveCredits) deny(a.id + ' 启用 Token 计费须设置正整数单次预扣上限');
    } else if (a.reserveCredits) deny(a.id + ' 只有 Token 计费可以设置预扣上限');
    if (!validActionRate(a))
      deny(a.id + ' 单位积分过高，可能超出结算精度，请降低单价或增大每份单位数');
  }
  for (const model of c.models) {
    if (needsExchangeRate(model) && !model.creditsPerUsd)
      deny(model.model + ' 存在非零售价，每美元兑换积分必须大于 0');
    if (!validModelRates(model))
      deny(model.model + ' 每百万 Token 折算积分超出可计费范围，请核对模型售价和积分兑换率');
  }
  unique('沙盒用户', c.sandboxAccounts);
  unique('首购计费项目', c.firstPurchaseActions);
  const products = new Map(c.products.map((p) => [p.sku, p]));
  const checkActions = (list: string[]) => {
    for (const a of list) if (!actions.has(a)) deny('找不到计费项目 ' + a);
  };
  checkActions(c.firstPurchaseActions);
  for (const action of seededActions)
    if (!actions.has(action.id)) deny('请保留内置计费项目 ' + action.id + '，可停用计费');
  for (const x of [...c.walls, ...c.campaigns]) {
    ranges(x.audience);
    unique(x.id + ' 受众平台', x.audience.platforms);
    unique(x.id + ' 受众国家', x.audience.countries);
    unique(x.id + ' 受众标签', x.audience.tags);
    const from = x.startsAt ? Date.parse(x.startsAt) : -Infinity,
      until = x.endsAt ? Date.parse(x.endsAt) : Infinity;
    if (!(until > from)) deny(x.id + ' 活动时间无效');
    if ('variants' in x) {
      unique(x.id + ' 触发场景', x.triggers);
      unique(x.id + ' 触发项目', x.actions);
      unique(
        '实验组',
        x.variants.map((v) => v.id),
      );
      checkActions(x.actions);
    }
    for (const v of 'variants' in x ? x.variants : [x]) {
      unique('商品', v.skus);
      for (const sku of v.skus) if (!products.has(sku)) deny('未知商品 ' + sku);
      if ('preferred' in v)
        for (const sku of [v.preferred, v.recommended])
          if (sku && (!products.has(sku) || (v.skus.length && !v.skus.includes(sku))))
            deny('默认或推荐商品必须在该组内 ' + sku);
    }
  }
  const bindings = new Set<string>();
  for (const p of c.products) {
    if ((p.kind === 'pack') !== (p.period === 'once')) deny(p.sku + ' 一次性包与订阅周期不符');
    if (p.kind === 'pack' && (!p.credits || p.benefits.length))
      deny(p.sku + ' 充值包须含积分，不能绑定会员权益');
    if (
      p.enabled &&
      (!p.mappings.some((m) => m.enabled) || (!p.name.en.trim() && !p.name['zh-CN'].trim()))
    )
      deny(p.sku + ' 上架前请填写名称并启用渠道');
    for (const m of p.mappings) {
      ranges(m);
      if (m.enabled && !m.amountMinor) deny('商品须有有效渠道报价 ' + p.sku);
      if (m.platform === 'android' && p.kind === 'subscription' && !m.basePlan)
        deny('Android 订阅需填写基础方案');
      if (m.platform === 'web' && !/^price_[A-Za-z0-9_]+$/.test(m.productId))
        deny('Web 商品需使用 Stripe Price ID');
      const k = m.platform + ':' + m.productId;
      if (bindings.has(k)) deny('商品映射重复 ' + k);
      bindings.add(k);
      if (
        m.enabled &&
        p.mappings.some(
          (b) =>
            m !== b &&
            b.enabled &&
            m.platform === b.platform &&
            m.minBuild <= (b.maxBuild || Infinity) &&
            b.minBuild <= (m.maxBuild || Infinity),
        )
      )
        deny('渠道版本区间重叠 ' + p.sku);
    }
    unique(
      '会员权益',
      p.benefits.map((b) => b.action),
    );
    checkActions(p.benefits.map((b) => b.action));
    for (const b of p.benefits)
      if (b.access !== 'allow' && (b.discountPercent || b.quota))
        deny(p.sku + ' 只有允许使用的权益可以设置减免和额度 ' + b.action);
    unique(p.sku + ' 可换档套餐', p.changeTo || []);
    for (const sku of p.changeTo || []) {
      const t = products.get(sku);
      if (
        !t ||
        p.kind !== 'subscription' ||
        !p.group ||
        t.group !== p.group ||
        t.period !== p.period ||
        t.rank === p.rank ||
        t.kind !== 'subscription'
      )
        deny('换档必须是同周期同组的不同等级 ' + sku);
    }
  }
  for (const prior of previous.products) {
    if (!prior.mappings.length) continue;
    const next = products.get(prior.sku);
    if (
      !next ||
      identity(next) !== identity(prior) ||
      prior.mappings.some(
        (m) =>
          !next.mappings.some(
            (n) =>
              m.platform === n.platform && m.productId === n.productId && m.basePlan === n.basePlan,
          ),
      )
    )
      deny('保留已登记商品及支付映射以处理历史订单，可关闭上架 ' + prior.sku);
  }
  for (const task of c.tasks) {
    if (!!task.limit !== !!task.days) deny(task.id + ' 限领次数与天数请一起填写');
    if (task.repeat === 'daily' && task.waitHours > DAILY_WAIT_HOURS)
      deny(task.id + ' 每日任务的等待时间必须小于 24 小时');
    if (task.goal > maxGoal(task)) deny(task.id + ' 该事件和领取频率的目标次数须为 1');
  }
  return c;
}
export const text = (zh: string, en: string): Copy => ({ 'zh-CN': zh, en });
export const all: Audience = {
  platforms: [],
  countries: [],
  tags: [],
  minBuild: 0,
  maxBuild: 0,
  customer: 'all',
  newDays: 7,
};
const seededActions: BillingAction[] = [
  ['fiction.start', '新建小说或续写存档', 'Start a story or continuation'],
  ['fiction.turn', '推进剧情或续写', 'Story turn or continuation'],
  ['reading.assistant', '阅读问答', 'Reading assistant'],
  ['reading.explain', '选文解释', 'Explain a passage'],
  ['reading.terms', '检索关键词', 'Search terms'],
  ['reading.translate', '翻译批次', 'Translate a batch'],
  ['fiction.create', '生成故事', 'Create story'],
  ['fiction.image', '生成插图', 'Generate image'],
  ['studio.image', '工作台出图', 'Studio image'],
  ['studio.image.hd', '高清出图', 'HD image'],
  ['studio.revise', '局部改写', 'Revise'],
  ['studio.revise.full', '全文改写', 'Full rewrite'],
  ['studio.video', '视频', 'Video'],
  ['studio.video.hd', '高清视频', 'HD video'],
  ['studio.audio', '音效', 'Sound effect'],
  ['studio.music', '完整音频', 'Music'],
  ['studio.portrait', '动态立绘', 'Portrait'],
  ['studio.expression', '立绘表情', 'Expression'],
].map(([id, zh, en]) => ({
  id,
  name: text(zh, en),
  enabled: true,
  memberOnly: false,
  guest: id === 'fiction.start',
  unit:
    id === 'reading.translate'
      ? 'character'
      : id.includes('image')
        ? 'image'
        : id.includes('video')
          ? 'second'
          : 'request',
  price: 0,
  per: id === 'reading.translate' ? 1000 : 1,
  freeCount: 0,
}));
export const initialConfig: BillingConfig = {
  enabled: false,
  platforms: { ios: false, android: false, web: false },
  mobileAI: {
    ios: { model: 'default', free: false },
    android: { model: 'default', free: false },
  },
  deepseek: {
    model: 'deepseek-ai/deepseek-v4.1-flash-1017-maas',
    contextWindow: 1048576,
    maxTokens: 1048576,
    reasoningEffort: 'none',
  },
  currency: 'USD',
  firstPurchaseSeconds: 600,
  firstPurchaseActions: ['fiction.turn'],
  welcome: 0,
  guestWelcome: 0,
  guestDaily: 0,
  guestPerMinute: 0,
  guestDailyPerIp: 0,
  inviteDays: 7,
  inviteTurns: 1,
  inviteHours: 24,
  rewardImageCap: 0,
  rewardMonthlyCap: 0,
  rewardExpiryDays: 0,
  sandbox: false,
  sandboxAccounts: [],
  products: [],
  actions: seededActions,
  models: [],
  tasks: [],
  campaigns: [],
  walls: [
    {
      id: 'main',
      enabled: true,
      audience: all,
      triggers: ['store', 'manual', 'insufficient', 'membership'],
      actions: [],
      threshold: 0,
      startsAt: '',
      endsAt: '',
      variants: [
        {
          id: 'default',
          weight: 100,
          title: text('积分与会员', 'Credits & membership'),
          subtitle: text('', ''),
          cta: text('继续', 'Continue'),
          layout: 'cards',
          skus: [],
          preferred: '',
          recommended: '',
          maxItems: 0,
        },
      ],
    },
  ],
};
