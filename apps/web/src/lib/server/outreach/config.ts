import 'server-only';
import { z } from 'zod';
import { database } from '@/prisma/database';
import type { Prisma } from '@/prisma/generated/client';
import {
  categories,
  targets,
  channels,
  events,
  triggers,
  platforms,
  emptyAudience,
  type Trigger,
  type Target,
  type Campaign,
  type Category,
  type OutreachConfig,
} from '@/api-client/outreach';

export type Tx = Prisma.TransactionClient;
export class OutreachError extends Error {
  constructor(
    message: string,
    readonly status = 400,
  ) {
    super(message);
  }
}
const text = z.string().trim().min(1);
const id = text.regex(/^[a-zA-Z0-9._-]+$/);
const n = z.number().int().nonnegative().max(2147483647);
const clock = z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/);
const date = z.string().refine((v) => v === '' || Number.isFinite(Date.parse(v)), '时间无效');
const dict = <T extends z.ZodType>(value: T) =>
  z
    .record(z.string().regex(/^[\w-]+$/), value)
    .refine((v) => !!Object.keys(v).length, '请添加语言文案');
const audience = z.strictObject({
  platforms: z.array(z.enum(platforms)),
  locales: z.array(text),
  countries: z.array(text),
  userIds: z.array(text),
  customer: z.enum(['any', 'free', 'paid', 'subscriber', 'expired']),
  minInactiveDays: n,
  maxInactiveDays: n,
  minAgeDays: n,
  maxAgeDays: n,
  minReads: n,
  minStories: n,
  tags: z.array(text).optional(),
  stages: z.array(z.enum(['S1', 'S2', 'S3', 'S4', 'S5', 'S6'])).optional(),
  minTurns: n.optional(),
  maxTurns: n.optional(),
  minIdleHours: n.optional(),
  maxIdleHours: n.optional(),
  trialOnly: z.boolean().optional(),
});
export const campaignSchema = z
  .strictObject({
    id,
    name: text,
    enabled: z.boolean(),
    priority: z.enum(['p0', 'p1', 'p2']),
    category: z.enum(categories),
    trigger: z.enum(triggers),
    cancelEvents: z.array(z.enum(events)),
    delays: z.array(n).min(1),
    days: n,
    scheduledAt: date,
    localTime: clock,
    startAt: date,
    endAt: date,
    audience,
    channels: z.array(z.enum(channels)).min(1),
    strategy: z.enum(['all', 'fallback']),
    cooldownHours: n,
    emailFollowupHours: n,
    variants: z
      .array(
        z.strictObject({
          id,
          weight: n,
          templates: dict(
            z.strictObject({
              title: text,
              body: text,
              emailSubject: z.string().optional(),
              emailBody: z.string().optional(),
              ctaLabel: z.string().optional(),
            }),
          ),
          target: z.enum(targets),
          targetId: z.string(),
        }),
      )
      .min(1),
  })
  .superRefine((c, ctx) => {
    const fail = (message: string) =>
      ctx.addIssue({ code: 'custom', message: c.name + ' · ' + message });
    if (
      new Set(c.variants.map((v) => v.id)).size !== c.variants.length ||
      !c.variants.some((v) => v.weight > 0)
    )
      fail('请检查实验组编号和权重');
    if (
      new Set(c.channels).size !== c.channels.length ||
      new Set(c.delays).size !== c.delays.length
    )
      fail('渠道和延迟不能重复');
    if (c.startAt && c.endAt && Date.parse(c.startAt) >= Date.parse(c.endAt))
      fail('开始时间必须早于结束时间');
    if (c.trigger === 'scheduled' && !c.scheduledAt) fail('请选择发送时间');
    if (c.emailFollowupHours && (!c.channels.includes('email') || c.channels.length === 1))
      fail('邮件补发需选择邮件及其他渠道');
  });
export const configSchema = z
  .strictObject({
    enabled: z.boolean(),
    channels: z.strictObject({ push: z.boolean(), email: z.boolean(), inbox: z.boolean() }),
    platforms: z.strictObject({ ios: z.boolean(), android: z.boolean(), web: z.boolean() }),
    maxRetries: n,
    retryMinutes: n.positive(),
    dailyLimit: n,
    weeklyLimit: n,
    policy: z.strictObject({
      p1QuietStart: clock,
      p1QuietEnd: clock,
      p1CooldownHours: n,
      firstWeekLimit: n,
      weeklyEmailLimit: n,
      slowAfter: n,
      pauseAfter: n,
      pauseDays: n,
      noRepeat: z.boolean(),
      allDevices: z.boolean(),
    }),
    quietStart: clock,
    quietEnd: clock,
    attributionHours: n,
    primer: z.strictObject({
      enabled: z.boolean(),
      cooldownDays: n,
      trigger: z.enum(['login', 'visit', 'read', 'story', 'manual']),
      templates: dict(z.strictObject({ title: text, body: text, accept: text, dismiss: text })),
    }),
    campaigns: z.array(campaignSchema),
  })
  .refine((v) => new Set(v.campaigns.map((c) => c.id)).size === v.campaigns.length, '活动编号重复');

export function localize<T>(copies: Record<string, T>, locale: string): T {
  const tag = locale.toLowerCase().replaceAll('_', '-');
  const exact = Object.keys(copies).find((k) => k.toLowerCase() === tag);
  return (
    copies[exact || ''] ??
    copies[tag.split('-')[0]] ??
    (tag.startsWith('zh') ? copies[/tw|hant|hk/.test(tag) ? 'zh-TW' : 'zh-CN'] : undefined) ??
    copies.en ??
    Object.values(copies)[0]
  );
}
function preset(
  trigger: Trigger,
  category: Category,
  target: Target,
  zh: string,
  en: string,
  body: string,
  english: string,
  options: Partial<Campaign> = {},
): Campaign {
  const transactional =
    category === 'account' || trigger.startsWith('translation_') || trigger === 'story_ready';
  return {
    id: trigger,
    name: zh,
    trigger,
    enabled: transactional,
    priority: transactional
      ? 'p0'
      : ['paywall', 'checkout', 'spent', 'cancel'].includes(trigger)
        ? 'p1'
        : 'p2',
    category,
    cancelEvents: [],
    delays: [0],
    days: 0,
    scheduledAt: '',
    localTime: '19:00',
    startAt: '',
    endAt: '',
    audience: { ...emptyAudience },
    channels: ['push', 'inbox'],
    strategy: transactional ? 'all' : 'fallback',
    cooldownHours: transactional ? 0 : 24,
    emailFollowupHours: 0,
    variants: [
      {
        id: 'A',
        weight: 100,
        target,
        targetId: '',
        templates: { 'zh-CN': { title: zh, body }, en: { title: en, body: english } },
      },
    ],
    ...options,
  };
}
const paid = ['purchase', 'subscription', 'renewal'] as const;
export const initial: OutreachConfig = {
  enabled: true,
  channels: { push: true, email: false, inbox: true },
  platforms: { ios: true, android: true, web: true },
  maxRetries: 3,
  retryMinutes: 5,
  dailyLimit: 1,
  weeklyLimit: 3,
  quietStart: '22:30',
  quietEnd: '09:00',
  policy: {
    p1QuietStart: '23:00',
    p1QuietEnd: '08:30',
    p1CooldownHours: 24,
    firstWeekLimit: 4,
    weeklyEmailLimit: 2,
    slowAfter: 4,
    pauseAfter: 7,
    pauseDays: 21,
    noRepeat: true,
    allDevices: false,
  },
  attributionHours: 72,
  primer: {
    enabled: true,
    cooldownDays: 7,
    trigger: 'read',
    templates: {
      'zh-CN': {
        title: '接收阅读通知',
        body: '翻译、互动小说或 AI 续写有新进展时收到通知。可以随时更改。',
        accept: '开启通知',
        dismiss: '暂不开启',
      },
      'zh-TW': {
        title: '接收閱讀通知',
        body: '翻譯、互動小說或 AI 續寫有新進展時收到通知。可隨時變更。',
        accept: '開啟通知',
        dismiss: '稍後再說',
      },
      en: {
        title: 'Stay up to date',
        body: 'Get notified when a translation, story turn or continuation is ready. Change this anytime.',
        accept: 'Enable notifications',
        dismiss: 'Maybe later',
      },
    },
  },
  campaigns: [
    preset(
      'translation_done',
      'reading',
      'book',
      '翻译已完成',
      'Translation ready',
      '《{{title}}》可以阅读了。',
      'Open {{title}} to read the translation.',
    ),
    preset(
      'translation_failed',
      'reading',
      'book',
      '翻译遇到问题',
      'Translation interrupted',
      '打开《{{title}}》查看进度并重试。',
      'Open {{title}} to review progress and retry.',
    ),
    preset(
      'story_ready',
      'story',
      'story',
      '新段落已写好',
      'Your next passage is ready',
      '打开存档，阅读刚写好的内容。',
      'Open your save to read the new passage.',
    ),
    preset(
      'reading_reminder',
      'reading',
      'book',
      '连续阅读提醒',
      'Keep your streak going',
      '今天也读几页吧。',
      'Take a few minutes to read today.',
      { days: 1 },
    ),
    preset(
      'daily',
      'reading',
      'library',
      '阅读计划提醒',
      'Your reading plan',
      '到你安排的阅读时间了。',
      'It’s time for your next reading session.',
    ),
    preset(
      'chapter',
      'story',
      'story',
      '新章节上线',
      'New chapter',
      '《{{title}}》有新内容了。',
      'There’s more to explore in {{title}}.',
    ),
    preset(
      'story_idle',
      'story',
      'story',
      '从上次停下的地方继续',
      'Pick up where you left off',
      '打开存档，看看接下来会发生什么。',
      'Open your save to see what happens next.',
      { days: 1, cancelEvents: ['story'] },
    ),
    preset(
      'ending',
      'story',
      'story',
      '探索另一种结局',
      'Explore another ending',
      '换一个选择，看看故事如何展开。',
      'Try a different choice and discover another path.',
      { delays: [1440], cancelEvents: ['story'] },
    ),
    preset(
      'register',
      'marketing',
      'library',
      '从正在读的地方续写',
      'Continue from your book',
      '打开一本书，在阅读工具里选择「AI 续写」。',
      'Open a book and choose AI continuation in the reader tools.',
      { delays: [120, 1440], cancelEvents: ['story'], cooldownHours: 6 },
    ),
    preset(
      'reward',
      'account',
      'billing',
      '免费积分到账',
      'Credits received',
      '已到账 {{amount}} 积分。',
      '{{amount}} credits were added to your balance.',
    ),
    preset(
      'credits_expiring',
      'account',
      'billing',
      '积分即将到期',
      'Credits expiring',
      '{{amount}} 积分将在 {{days}} 天内到期。',
      '{{amount}} credits expire within {{days}} days.',
      { days: 3, enabled: false },
    ),
    preset(
      'subscription_expiring',
      'account',
      'billing',
      '会员即将到期',
      'Membership ending',
      '会员将在 {{days}} 天内到期。',
      'Your membership ends within {{days}} days.',
      { days: 3, enabled: false, cancelEvents: [...paid, 'resume'] },
    ),
    preset(
      'subscription_expiring',
      'account',
      'billing',
      '试用即将结束',
      'Trial ending',
      '请查看试用方案及续费信息。',
      'Review your plan and renewal details.',
      { id: 'trial', days: 1, audience: { ...emptyAudience, trialOnly: true }, enabled: false },
    ),
    preset(
      'subscription',
      'account',
      'billing',
      '会员已开通',
      'Membership active',
      '你的会员权益已生效。',
      'Your membership is now active.',
    ),
    preset(
      'renewal',
      'account',
      'billing',
      '续费成功',
      'Membership renewed',
      '你的会员已续费。',
      'Your membership was renewed.',
    ),
    preset(
      'payment_failed',
      'account',
      'billing',
      '扣款失败',
      'Payment failed',
      '请检查付款方式和订单状态。',
      'Review your payment method and order status.',
      { cancelEvents: [...paid] },
    ),
    preset(
      'purchase',
      'account',
      'billing',
      '充值到账',
      'Top-up complete',
      '已到账 {{amount}} 积分。',
      '{{amount}} credits have been added.',
    ),
    preset(
      'refund',
      'account',
      'billing',
      '退款完成',
      'Refund processed',
      '请在订单中查看退款详情。',
      'View your refund details in orders.',
    ),
    preset(
      'cancel',
      'marketing',
      'billing',
      '会员续订提醒',
      'Membership options',
      '打开会员中心查看当前权益。',
      'Review your current membership benefits.',
      { delays: [1440], cancelEvents: [...paid, 'resume'] },
    ),
    preset(
      'paywall',
      'marketing',
      'billing',
      '付款前离开',
      'Review your options',
      '上次查看的方案仍可在会员中心找到。',
      'Revisit the plans you explored.',
      { delays: [60, 360], cancelEvents: [...paid], cooldownHours: 4 },
    ),
    preset(
      'checkout',
      'marketing',
      'billing',
      '未完成付款',
      'Review your order',
      '请在订单中查看付款状态。',
      'Check the status of your order.',
      { delays: [60], cancelEvents: [...paid] },
    ),
    preset(
      'spent',
      'marketing',
      'billing',
      '积分使用提醒',
      'Check your balance',
      '查看余额和免费积分任务。',
      'View your balance and credit rewards.',
      { delays: [240, 1440], cancelEvents: [...paid, 'reward'] },
    ),
    preset(
      'first_offer',
      'marketing',
      'billing',
      '首充优惠',
      'First purchase offer',
      '查看适合你的首次充值方案。',
      'Explore first purchase offers.',
      { days: 1, audience: { ...emptyAudience, customer: 'free' }, cancelEvents: [...paid] },
    ),
    preset(
      'manual',
      'marketing',
      'billing',
      '限时礼包',
      'Limited-time offer',
      '点击查看最新礼包。',
      'View current offers.',
      { id: 'bundle' },
    ),
    preset(
      'manual',
      'marketing',
      'billing',
      '会员促销',
      'Membership offers',
      '查看最新会员优惠。',
      'Explore current membership offers.',
      { id: 'membership' },
    ),
    ...[1, 3, 7, 14, 30].map((days) =>
      preset(
        'inactive',
        'marketing',
        'library',
        days + ' 天未读提醒',
        'Return to your library',
        '书已翻到上次停下的那一页。',
        'Continue reading from where you left off.',
        {
          id: 'inactive_' + days,
          days,
          cancelEvents: ['visit', 'read', 'story'],
          audience: { ...emptyAudience, maxInactiveDays: days + 1 },
          ...(days >= 14
            ? { channels: ['push', 'email'] as Campaign['channels'], emailFollowupHours: 6 }
            : {}),
        },
      ),
    ),
    preset(
      'manual',
      'marketing',
      'settings',
      '新版本发布',
      'A new release',
      '查看这次更新的内容。',
      'Discover the latest changes.',
      { id: 'release' },
    ),
    preset(
      'manual',
      'marketing',
      'home',
      '重要功能上线',
      'New features',
      '来看看新功能。',
      'See what’s new.',
      { id: 'feature' },
    ),
  ],
};
export async function current(tx: Tx = database) {
  const [r] = await tx.$queryRaw<
    { version: number; config: OutreachConfig }[]
  >`SELECT version,config FROM outreach_config ORDER BY version DESC LIMIT 1`;
  return r ?? { version: 0, config: initial };
}
