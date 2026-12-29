// Data exchanged by the web app, native app, and billing administration.
export type Platform = 'ios' | 'android' | 'web';
export type Copy = { 'zh-CN': string; en: string; ja?: string; ko?: string; 'zh-TW'?: string };
export type Limit = { firstPurchase: boolean; times: number; days: number };
export type Audience = {
  platforms: Platform[];
  countries: string[];
  tags: string[];
  minBuild: number;
  maxBuild: number;
  customer: 'all' | 'new' | 'returning' | 'paid' | 'unpaid' | 'member' | 'nonmember';
  newDays: number;
};
export type Mapping = {
  platform: Platform;
  productId: string;
  basePlan: string;
  enabled: boolean;
  minBuild: number;
  maxBuild: number;
  currency: string;
  amountMinor: number;
};
export type Benefit = {
  action: string;
  access: 'allow' | 'deny' | 'unlimited';
  discountPercent: number;
  quota: number;
};
export type BillingProduct = {
  sku: string;
  kind: 'pack' | 'subscription';
  name: Copy;
  description: Copy;
  badge: Copy;
  enabled: boolean;
  credits: number;
  period: 'once' | 'month' | 'year';
  rank: number;
  group: string;
  changeTo: string[] | null;
  benefits: Benefit[];
  limit: Limit;
  bonus: number;
  bonusLimit: Limit;
  mappings: Mapping[];
};
export type BillingAction = {
  id: string;
  name: Copy;
  unit: 'request' | 'character' | 'token' | 'image' | 'second';
  price: number;
  per: number;
  enabled: boolean;
  memberOnly: boolean;
  freeCount: number;
  reserveCredits?: number;
  guest: boolean;
};
export type ModelPrice = {
  model: string;
  inputCost: number;
  outputCost: number;
  cacheCost: number;
  inputPrice: number;
  outputPrice: number;
  cachePrice: number;
  creditsPerUsd: number;
};
export type Task = {
  id: string;
  enabled: boolean;
  name: Copy;
  description: Copy;
  event:
    | 'checkin'
    | 'ending'
    | 'invite_join'
    | 'friend_join'
    | 'invite_qualified'
    | 'friend_qualified'
    | 'friend_paid'
    | 'turn'
    | 'image_shared';
  credits: number;
  expiresDays: number;
  repeat: 'once' | 'daily' | 'each';
  goal: number;
  waitHours: number;
  limit: number;
  days: number;
  auto: boolean;
};
export type Campaign = {
  id: string;
  enabled: boolean;
  audience: Audience;
  startsAt: string;
  endsAt: string;
  skus: string[];
  bonus: number;
  bonusPercent: number;
  limit: Limit;
  label: Copy;
};
export type Trigger = 'store' | 'insufficient' | 'membership' | 'low' | 'manual';
export type Variant = {
  id: string;
  weight: number;
  title: Copy;
  subtitle: Copy;
  cta: Copy;
  layout: 'cards' | 'list' | 'compact';
  skus: string[];
  preferred: string;
  recommended: string;
  maxItems: number;
};
export type Wall = {
  id: string;
  enabled: boolean;
  audience: Audience;
  triggers: Trigger[];
  actions: string[];
  threshold: number;
  startsAt: string;
  endsAt: string;
  variants: Variant[];
};
export type PlatformBilling = Record<Platform, boolean>;
export const mobileAIActions: readonly string[] = [
  'reading.assistant',
  'reading.explain',
  'reading.terms',
  'reading.translate',
  'fiction.start',
  'fiction.turn',
];
export type BillingConfig = {
  enabled: boolean;
  platforms: PlatformBilling;
  mobileAI: Record<'ios' | 'android', { model: 'default' | 'gcp-deepseek'; free: boolean }>;
  deepseek: {
    model: string;
    contextWindow: number;
    maxTokens: number;
    reasoningEffort: 'none' | 'low' | 'medium' | 'high';
  };
  currency: string;
  firstPurchaseSeconds: number;
  firstPurchaseActions: string[];
  welcome: number;
  guestWelcome: number;
  guestDaily: number;
  guestPerMinute: number;
  guestDailyPerIp: number;
  inviteDays: number;
  inviteTurns: number;
  inviteHours: number;
  rewardImageCap: number;
  rewardMonthlyCap: number;
  rewardExpiryDays: number;
  sandbox: boolean;
  sandboxAccounts: string[];
  products: BillingProduct[];
  actions: BillingAction[];
  models: ModelPrice[];
  tasks: Task[];
  campaigns: Campaign[];
  walls: Wall[];
};
export type Wallet = {
  available: number;
  held: number;
  permanent: number;
  subscription: number;
  limited: number;
  reward: number;
  expiring: { amount: number; expiresAt: string }[];
};
export type Member = {
  sku: string;
  platform: Platform | 'admin';
  endsAt: string;
  renewing: boolean;
  name: Copy;
  remaining: Record<string, number>;
  rank: number;
  group: string;
  period: string;
  changeTo: string[] | null;
  productId: string;
  basePlan: string;
};
export type Offer = Omit<BillingProduct, 'mappings' | 'bonusLimit'> & {
  mapping: Mapping;
  campaign: string;
  expiresAt: string;
  label: Copy;
};
export type Entry = {
  id: string;
  kind: string;
  action: string;
  amount: number;
  at: string;
  bucket: string;
};
export type TaskView = Pick<
  Task,
  'id' | 'name' | 'description' | 'goal' | 'credits' | 'expiresDays' | 'event'
> & { progress: number; claimable: number; readyAt: string };
export type BillingSnapshot = {
  version: number;
  enabled: boolean;
  platform: Platform;
  userId: string;
  accountToken: string;
  accountTokens?: string[];
  payments: boolean;
  portal: boolean;
  wallet: Wallet;
  member: Member | null;
  offers: Offer[];
  actions: (BillingAction & { freeAI?: boolean })[];
  tasks: TaskView[];
  inviteCode: string;
  invited: boolean;
  entries: Entry[];
  cursor: string;
  wall: Variant | null;
  wallId: string;
  serverTime: string;
};
export type BillingHistory = {
  version: number;
  actor: string;
  reason: string;
  at: string;
  config: BillingConfig;
};
export type AdminConfig = {
  config: BillingConfig;
  vertexProject: string;
  version: number;
  history: BillingHistory[];
  payments: Record<Platform, boolean>;
  experiments: {
    wall: string;
    variant: string;
    views: number;
    selections: number;
    purchases: number;
  }[];
};
export type AdminWallet = Pick<
  BillingSnapshot,
  'userId' | 'wallet' | 'member' | 'entries' | 'cursor'
> & {
  email: string;
  tags: string[];
  audit: { at: string; actor: string; reason: string; operation: string }[];
};
export type PurchaseEvent = {
  userId: string;
  platform: Platform;
  eventId: string;
  transaction: string;
  subscriptionId?: string;
  sku: string;
  type:
    | 'pack'
    | 'renew'
    | 'cancel'
    | 'resume'
    | 'expire'
    | 'refund'
    | 'revoke'
    | 'trial'
    | 'refund_reversed'
    | 'extend';
  occurredAt: Date;
  start?: Date;
  end?: Date;
  amountMinor: number;
  currency: string;
  refundedMinor?: number;
  cumulative?: boolean;
  fullRefund?: boolean;
  productId?: string;
  paymentId?: string;
  checkoutKey?: string;
};

export function billingEnabled(
  config: Pick<BillingConfig, 'enabled' | 'platforms'>,
  platform?: Platform,
): boolean {
  const p = config.platforms;
  if (!p) return Boolean(config.enabled);
  return platform ? Boolean(p[platform]) : Boolean(p.ios || p.android || p.web);
}
