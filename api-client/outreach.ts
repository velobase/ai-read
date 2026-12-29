export const platforms = ['ios', 'android', 'web'] as const;
export const categories = ['reading', 'story', 'account', 'marketing'] as const;
export const targets = [
  'home',
  'library',
  'book',
  'story',
  'billing',
  'inbox',
  'settings',
] as const;
export const channels = ['push', 'inbox', 'email'] as const;
export const events = [
  'register',
  'login',
  'visit',
  'read',
  'story',
  'favorite',
  'translation_done',
  'translation_failed',
  'story_ready',
  'chapter',
  'reward',
  'purchase',
  'subscription',
  'renewal',
  'refund',
  'payment_failed',
  'cancel',
  'expired',
  'offer',
  'update',
  'paywall',
  'checkout',
  'spent',
  'ending',
  'resume',
] as const;
export const triggers = [
  ...events,
  'manual',
  'scheduled',
  'daily',
  'inactive',
  'story_idle',
  'reading_reminder',
  'subscription_expiring',
  'credits_expiring',
  'first_offer',
] as const;
export type Platform = (typeof platforms)[number];
export type Category = (typeof categories)[number];
export type Target = (typeof targets)[number];
export type Channel = (typeof channels)[number];
export type Trigger = (typeof triggers)[number];
export type Preferences = Record<Channel | Category | 'preview', boolean>;
export const defaultPreferences: Preferences = {
  preview: true,
  push: true,
  inbox: true,
  email: false,
  reading: true,
  story: true,
  account: true,
  marketing: false,
};
export type NotificationPayload = {
  storySaveId?: string;
  isContinuation?: boolean;
  deliveryId: string;
  title: string;
  body: string;
  target: Target;
  targetId: string;
  category: Category;
  emailSubject?: string;
  emailBody?: string;
  ctaLabel?: string;
};
export type InboxItem = NotificationPayload & {
  createdAt: string;
  readAt: string | null;
  openedAt: string | null;
};
export type Primer = {
  enabled: boolean;
  title: string;
  body: string;
  accept: string;
  dismiss: string;
  cooldownDays: number;
  trigger: 'login' | 'visit' | 'read' | 'story' | 'manual';
};
export type OutreachSnapshot = {
  userId: string;
  enabled: boolean;
  registered: boolean;
  publicKey: string;
  preferences: Preferences;
  opened?: NotificationPayload;
  primer: Primer;
  unread: number;
  messages: InboxItem[];
  cursor: string | null;
};
export type OutreachRequest = {
  op:
    | 'snapshot'
    | 'register'
    | 'unregister'
    | 'settings'
    | 'read'
    | 'readAll'
    | 'open'
    | 'received'
    | 'event'
    | 'delete';
  installationId: string;
  platform: Platform;
  locale?: string;
  timezone?: string;
  token?: string;
  nativeToken?: string;
  subscription?: unknown;
  preferences?: Partial<Preferences>;
  id?: string;
  via?: Channel;
  event?: 'visit' | 'read' | 'story' | 'favorite' | 'login';
  targetId?: string;
  cursor?: string;
};
export type Copy = {
  title: string;
  body: string;
  emailSubject?: string;
  emailBody?: string;
  ctaLabel?: string;
};
export type Variant = {
  id: string;
  weight: number;
  templates: Record<string, Copy>;
  target: Target;
  targetId: string;
};
export type Audience = {
  tags?: string[];
  stages?: string[];
  minTurns?: number;
  maxTurns?: number;
  minIdleHours?: number;
  maxIdleHours?: number;
  trialOnly?: boolean;
  platforms: Platform[];
  locales: string[];
  countries: string[];
  userIds: string[];
  customer: 'any' | 'free' | 'paid' | 'subscriber' | 'expired';
  minInactiveDays: number;
  maxInactiveDays: number;
  minAgeDays: number;
  maxAgeDays: number;
  minReads: number;
  minStories: number;
};
export type Campaign = {
  id: string;
  name: string;
  enabled: boolean;
  priority: 'p0' | 'p1' | 'p2';
  category: Category;
  trigger: Trigger;
  cancelEvents: (typeof events)[number][];
  delays: number[];
  days: number;
  scheduledAt: string;
  localTime: string;
  startAt: string;
  endAt: string;
  audience: Audience;
  channels: Channel[];
  strategy: 'all' | 'fallback';
  cooldownHours: number;
  emailFollowupHours: number;
  variants: Variant[];
};
export const emptyAudience: Audience = {
  platforms: [],
  locales: [],
  countries: [],
  userIds: [],
  customer: 'any',
  minInactiveDays: 0,
  maxInactiveDays: 0,
  minAgeDays: 0,
  maxAgeDays: 0,
  minReads: 0,
  minStories: 0,
};
export type OutreachConfig = {
  enabled: boolean;
  channels: Record<Channel, boolean>;
  platforms: Record<Platform, boolean>;
  maxRetries: number;
  retryMinutes: number;
  dailyLimit: number;
  weeklyLimit: number;
  policy: {
    p1QuietStart: string;
    p1QuietEnd: string;
    p1CooldownHours: number;
    firstWeekLimit: number;
    weeklyEmailLimit: number;
    slowAfter: number;
    pauseAfter: number;
    pauseDays: number;
    noRepeat: boolean;
    allDevices: boolean;
  };
  quietStart: string;
  quietEnd: string;
  attributionHours: number;
  primer: Omit<Primer, 'title' | 'body' | 'accept' | 'dismiss'> & {
    templates: Record<string, Pick<Primer, 'title' | 'body' | 'accept' | 'dismiss'>>;
  };
  campaigns: Campaign[];
};
export type OutreachStats = {
  campaignId: string;
  variant: string;
  queued: number;
  returned: number;
  unsubscribed: number;
  bounced: number;
  complained: number;
  clicked: number;
  sent: number;
  delivered: number;
  opened: number;
  failed: number;
  read: number;
  story: number;
  purchase: number;
  subscription: number;
};
export type AdminOutreachSnapshot = {
  config: OutreachConfig;
  version: number;
  history: { version: number; actor: string; reason: string; createdAt: string }[];
  readiness: Record<Platform | 'email', boolean>;
  stats: OutreachStats[];
  records: {
    id: string;
    userId: string;
    campaignId: string;
    variant: string;
    status: string;
    channels: Channel[];
    createdAt: string;
    sentAt: string | null;
    deliveredAt: string | null;
    openedAt: string | null;
    isTest: boolean;
    attempts: {
      channel: Channel;
      provider: string;
      status: string;
      tries: number;
      error: string | null;
      receiptAt: string | null;
      deliveredAt: string | null;
    }[];
    openedChannel: Channel | null;
  }[];
  estimate?: number;
  reachable?: Record<Channel, number>;
  message?: string;
};
export type AdminOutreachRequest = {
  op: 'snapshot' | 'publish' | 'rollback' | 'estimate' | 'test' | 'launch' | 'validate';
  channel?: Channel;
  locale?: string;
  from?: string;
  to?: string;
  version?: number;
  config?: OutreachConfig;
  reason?: string;
  restoreVersion?: number;
  campaign?: Campaign;
  userId?: string;
  campaignId?: string;
};
