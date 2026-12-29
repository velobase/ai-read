import { useState, type ReactNode } from 'react';
import type { Translate } from '../admin-language';

const copy: Record<string, [string, string]> = {
  home: ['首页', 'Home'],
  library: ['书架', 'Library'],
  book: ['指定书籍', 'Book'],
  story: ['互动小说与 AI 续写', 'Interactive fiction and AI continuations'],
  billing: ['积分与订阅', 'Billing'],
  inbox: ['站内信', 'Inbox'],
  settings: ['通知偏好', 'Notification settings'],
  reading: ['阅读', 'Reading'],
  account: ['账号', 'Account'],
  marketing: ['活动与优惠', 'Offers'],
  push: ['系统推送', 'Push'],
  email: ['邮件', 'Email'],
  ios: ['iOS', 'iOS'],
  android: ['Android', 'Android'],
  web: ['Web', 'Web'],
  all: ['所有选中渠道', 'All selected channels'],
  fallback: ['按顺序选择首个可达渠道', 'First available in order'],
  register: ['注册', 'Registration'],
  login: ['登录', 'Sign-in'],
  visit: ['访问', 'Visit'],
  read: ['打开阅读器', 'Reader opened'],
  favorite: ['置顶书籍', 'Book pinned'],
  translation_done: ['翻译完成', 'Translation complete'],
  translation_failed: ['翻译失败', 'Translation failed'],
  story_ready: ['故事或续写就绪', 'Story or continuation ready'],
  chapter: ['章节更新', 'Chapter update'],
  reward: ['奖励到账', 'Reward'],
  purchase: ['购买', 'Purchase'],
  subscription: ['订阅', 'Subscription'],
  renewal: ['续订', 'Renewal'],
  refund: ['退款', 'Refund'],
  payment_failed: ['支付失败', 'Payment failed'],
  cancel: ['取消订阅', 'Cancellation'],
  expired: ['已过期', 'Expired'],
  offer: ['优惠', 'Offer'],
  update: ['版本更新', 'App update'],
  paywall: ['展示付费页', 'Paywall shown'],
  checkout: ['开始结账', 'Checkout'],
  spent: ['消耗积分', 'Credits spent'],
  ending: ['故事或续写结局', 'Story or continuation ending'],
  resume: ['恢复自动续费', 'Resume auto-renewal'],
  returned: ['24 小时内回访', 'Returned within 24h'],
  unsubscribed: ['退订', 'Unsubscribed'],
  bounced: ['退信', 'Bounced'],
  complained: ['投诉', 'Complaints'],
  clicked: ['邮件点击', 'Email clicks'],
  manual: ['手动', 'Manual'],
  scheduled: ['指定时间', 'Scheduled'],
  daily: ['每日', 'Daily'],
  inactive: ['用户未活跃', 'Inactive user'],
  story_idle: ['故事或续写暂停', 'Story or continuation paused'],
  reading_reminder: ['阅读提醒', 'Reading reminder'],
  subscription_expiring: ['订阅即将到期', 'Expiring subscription'],
  credits_expiring: ['积分即将过期', 'Expiring credits'],
  first_offer: ['首次优惠', 'First offer'],
  any: ['不限', 'Any'],
  free: ['免费用户', 'Free'],
  paid: ['付费用户', 'Paying'],
  subscriber: ['订阅中', 'Subscriber'],
  S1: ['S1 新用户', 'S1 New'],
  S2: ['S2 互动', 'S2 Engaged'],
  S3: ['S3 免费', 'S3 Free'],
  S4: ['S4 会员', 'S4 Member'],
  S5: ['S5 留存', 'S5 Retained'],
  S6: ['S6 沉默', 'S6 Dormant'],
  queued: ['排队', 'Queued'],
  sent: ['已发送', 'Sent'],
  sending: ['发送中', 'Sending'],
  delivered: ['已送达', 'Delivered'],
  opened: ['已打开', 'Opened'],
  failed: ['失败', 'Failed'],
  skipped: ['跳过', 'Skipped'],
  cancelled: ['已取消', 'Cancelled'],
};

export function label(key: string, t: Translate) {
  return Object.hasOwn(copy, key) ? t(...copy[key]) : key;
}

export function Block({
  title,
  note,
  children,
}: {
  title: string;
  note?: string;
  children: ReactNode;
}) {
  return (
    <section className="out-block">
      <div>
        <h2>{title}</h2>
        {note && <p className="admin-note mt-1">{note}</p>}
      </div>
      {children}
    </section>
  );
}

export function Text({
  title,
  value,
  onChange,
  type = 'text',
  rows,
  placeholder,
  disabled,
}: {
  title: string;
  value: string;
  onChange: (v: string) => void;
  type?: string;
  rows?: number;
  placeholder?: string;
  disabled?: boolean;
}) {
  const props = { className: 'admin-input', value, placeholder, disabled, dir: 'auto' };
  return (
    <label className="admin-field">
      {title}
      {rows ? (
        <textarea {...props} rows={rows} onChange={(e) => onChange(e.target.value)} />
      ) : (
        <input {...props} type={type} onChange={(e) => onChange(e.target.value)} />
      )}
    </label>
  );
}

export function NumberField({
  title,
  value,
  onChange,
  min = 0,
}: {
  title: string;
  value: number;
  onChange: (v: number) => void;
  min?: number;
}) {
  return (
    <label className="admin-field">
      {title}
      <input
        className="admin-input"
        type="number"
        min={min}
        step={1}
        value={value}
        onChange={(e) => onChange(Number(e.target.value))}
      />
    </label>
  );
}

export function List({
  title,
  values,
  onChange,
  placeholder,
}: {
  title: string;
  values: string[];
  onChange: (v: string[]) => void;
  placeholder?: string;
}) {
  const [focused, setFocused] = useState<string | null>(null);
  return (
    <label className="admin-field">
      {title}
      <input
        className="admin-input"
        placeholder={placeholder}
        value={focused ?? values.join(', ')}
        onBlur={() => setFocused(null)}
        onChange={(e) => {
          setFocused(e.target.value);
          onChange(Array.from(new Set(e.target.value.split(/[,，\s]+/).filter(Boolean))));
        }}
      />
    </label>
  );
}

export function Select<K extends string>({
  title,
  value,
  values,
  onChange,
  t,
}: {
  title: string;
  value: K;
  values: readonly K[];
  onChange: (v: K) => void;
  t: Translate;
}) {
  return (
    <label className="admin-field">
      {title}
      <select className="admin-input" value={value} onChange={(e) => onChange(e.target.value as K)}>
        {values.map((v) => (
          <option key={v} value={v}>
            {label(v, t)}
          </option>
        ))}
      </select>
    </label>
  );
}

export function Check({
  title,
  checked,
  onChange,
}: {
  title: string;
  checked: boolean;
  onChange: (v: boolean) => void;
}) {
  return (
    <label className="out-check">
      <input type="checkbox" checked={checked} onChange={(e) => onChange(e.target.checked)} />
      {title}
    </label>
  );
}

export function Choices<K extends string>({
  title,
  selected,
  values,
  onChange,
  t,
}: {
  title: string;
  selected: K[];
  values: readonly K[];
  onChange: (v: K[]) => void;
  t: Translate;
}) {
  return (
    <fieldset>
      <legend className="mb-1.5 text-xs">{title}</legend>
      <div className="admin-actions">
        {values.map((v) => (
          <Check
            key={v}
            title={label(v, t)}
            checked={selected.includes(v)}
            onChange={(ok) => onChange(ok ? [...selected, v] : selected.filter((k) => k !== v))}
          />
        ))}
      </div>
    </fieldset>
  );
}

export function DateTime({
  title,
  value,
  onChange,
}: {
  title: string;
  value: string;
  onChange: (v: string) => void;
}) {
  const date = new Date(value);
  const local = isNaN(date.getTime())
    ? ''
    : new Date(date.getTime() - date.getTimezoneOffset() * 60000).toISOString().slice(0, 16);
  return (
    <Text
      type="datetime-local"
      title={title}
      value={local}
      onChange={(v) => onChange(v ? new Date(v).toISOString() : '')}
    />
  );
}
