import { useEffect, useRef, useState, type ReactNode } from 'react';
import { ArrowDown, ArrowUp, CopyPlus, Plus, Trash2, X } from 'lucide-react';
import { MAX_INTEGER } from '@/lib/billing-constraints';
import {
  billingEnabled,
  type AdminConfig,
  type BillingConfig,
  type Copy,
  type Platform,
} from '@/api-client/billing';
import { useAdminLanguage, type Translate } from '../admin-language';

export type Editor<T> = { value: T; change: (value: T) => void };
export type Choice<T extends string = string> = readonly [T, string];
export const platforms: Choice<Platform>[] = [
  ['ios', 'iOS'],
  ['android', 'Android'],
  ['web', 'Web'],
];
export const providers: Record<Platform, string> = {
  ios: 'Apple App Store',
  android: 'Google Play',
  web: 'Stripe',
};

export function ChannelStatus({
  config,
  payments,
  review = false,
}: {
  config: BillingConfig;
  payments: AdminConfig['payments'];
  review?: boolean;
}) {
  const t = useAdminLanguage();
  const channels = platforms.map(([platform, name]) => {
    const listed = config.products.filter(
      (product) =>
        product.enabled &&
        product.mappings.some((mapping) => mapping.platform === platform && mapping.enabled),
    ).length;
    return {
      name,
      platform,
      listed,
      configured: payments[platform],
      active: billingEnabled(config, platform),
    };
  });
  if (review) {
    const missing = channels
      .filter((c) => c.active && !c.configured && c.listed)
      .map((c) => providers[c.platform]);
    return missing.length > 0 ? (
      <p className="admin-warning">
        {missing.join('、')} ·{' '}
        {t(
          '有上架商品但服务端支付凭据未配置，用户将无法在这些渠道购买。',
          'Products are listed, but server payment credentials are missing. These channels cannot accept purchases.',
        )}
      </p>
    ) : null;
  }
  return (
    <Section
      title={t('服务端验单与支付凭据', 'Server verification & payment credentials')}
      hint={t(
        '状态由服务端提供，仅表示所需凭据是否已配置。商品数来自当前草稿，实际展示还取决于渠道版本、活动和用户分群。',
        'The server reports credential configuration only. Listed SKU counts reflect the draft. Build ranges, campaigns and audiences further affect availability.',
      )}
    >
      <div className="b-grid">
        {channels.map(({ name, platform, listed, configured, active }) => (
          <div key={platform} className="b-box b-stack">
            <div className="admin-actions">
              <strong className="mr-auto">{providers[platform]}</strong>
              <span className="admin-badge" data-tone={active ? 'success' : 'muted'}>
                {active ? t('计费已开', 'Billing on') : t('计费已关', 'Billing off')}
              </span>
              <span className="admin-badge" data-tone={configured ? 'success' : 'warning'}>
                {configured ? t('凭据已配置', 'Configured') : t('缺少凭据', 'Missing credentials')}
              </span>
            </div>
            <div>
              <span>
                {name} ·{' '}
                {platform === 'web'
                  ? t('支付与回调验签', 'Payments & webhook verification')
                  : t('服务端验单', 'Server purchase verification')}
              </span>
              <p className="admin-note">
                {listed} {t('个上架商品', 'listed SKUs')}
              </p>
            </div>
          </div>
        ))}
      </div>
    </Section>
  );
}

export const emptyCopy = (): Copy => ({ 'zh-CN': '', en: '' });
export function caption(value: Copy, t: Translate) {
  return value[t('zh-CN', 'en') as 'zh-CN' | 'en'] || value['zh-CN'] || value.en;
}
export function options(items: { id: string; name: Copy }[], t: Translate): Choice[] {
  return items.map((item) => [item.id, caption(item.name, t) || item.id]);
}
export function products(config: BillingConfig, t: Translate): Choice[] {
  return config.products.map((item) => [item.sku, caption(item.name, t) || item.sku]);
}
export function time(iso: string, t: Translate) {
  return iso ? new Date(iso).toLocaleString(t('zh-CN', 'en-US')) : '—';
}

export function Field({
  label,
  value,
  change,
  placeholder,
  multiline,
  required,
  disabled,
  mono,
}: Editor<string> & {
  label: string;
  placeholder?: string;
  multiline?: boolean;
  required?: boolean;
  disabled?: boolean;
  mono?: boolean;
}) {
  const props = {
    className: 'admin-input' + (mono ? ' font-mono' : ''),
    value,
    placeholder,
    required,
    disabled,
    autoComplete: 'off',
    spellCheck: !mono,
  };
  return (
    <label className="admin-field">
      {label}
      {multiline ? (
        <textarea {...props} rows={3} onChange={(e) => change(e.target.value)} />
      ) : (
        <input {...props} onChange={(e) => change(e.target.value)} />
      )}
    </label>
  );
}
export function Num({
  label,
  value,
  change,
  min = 0,
  max = MAX_INTEGER,
  decimal,
  hint,
}: Editor<number> & {
  label: string;
  min?: number;
  max?: number;
  decimal?: boolean;
  hint?: string;
}) {
  const t = useAdminLanguage();
  const invalid =
    !Number.isFinite(value) ||
    value < min ||
    value > max ||
    (!decimal && !Number.isSafeInteger(value));
  return (
    <label className="admin-field">
      {label}
      <input
        className="admin-input"
        type="number"
        required
        step={decimal ? 'any' : 1}
        min={min}
        max={max}
        aria-invalid={invalid}
        value={Number.isFinite(value) ? value : ''}
        onChange={(e) => change(e.target.valueAsNumber)}
      />
      {invalid && (
        <span className="admin-danger">
          {decimal ? t('有效范围', 'Allowed range') : t('整数范围', 'Integer range')} {min} – {max}
        </span>
      )}
      {hint && <span className="admin-subtle">{hint}</span>}
    </label>
  );
}
export function Select<T extends string>({
  value,
  change,
  label,
  choices,
  disabled,
}: Editor<T> & { label: string; choices: readonly Choice<T>[]; disabled?: boolean }) {
  return (
    <label className="admin-field">
      {label}
      <select
        className="admin-input"
        disabled={disabled}
        value={value}
        onChange={(e) => change(e.target.value as T)}
      >
        {!choices.some(([id]) => id === value) && <option value={value}>{value || '—'}</option>}
        {choices.map(([key, name], i) => (
          <option key={i} value={key}>
            {name}
          </option>
        ))}
      </select>
    </label>
  );
}
export function Check({ label, value, change }: Editor<boolean> & { label: string }) {
  return (
    <label className="b-check">
      <input type="checkbox" checked={value} onChange={(e) => change(e.target.checked)} />
      {label}
    </label>
  );
}
export function Multi<T extends string>({
  label,
  value,
  change,
  choices,
  hint,
}: Editor<T[]> & {
  label: string;
  choices: readonly Choice<T>[];
  hint?: string;
}) {
  const t = useAdminLanguage();
  const missing = value.filter((key) => !choices.some(([id]) => id === key));
  return (
    <fieldset className="b-picks">
      <legend>{label}</legend>
      {hint && <p className="admin-note">{hint}</p>}
      <div className="admin-actions">
        {choices.map(([key, name], i) => (
          <Check
            key={i}
            label={name === key ? name : name + ' · ' + key}
            value={value.includes(key)}
            change={(v) => change(v ? [...value, key] : value.filter((id) => id !== key))}
          />
        ))}
        {missing.map((key) => (
          <span key={key} className="admin-danger">
            <Check
              label={key}
              value={true}
              change={() => change(value.filter((id) => id !== key))}
            />
          </span>
        ))}
        {!choices.length && !missing.length && (
          <span className="admin-subtle">{t('暂无可选项', 'No options available')}</span>
        )}
      </div>
    </fieldset>
  );
}
function splitList(text: string) {
  return text.split(/[\s,，]+/).filter(Boolean);
}
export function List({ label, value, change }: Editor<string[]> & { label: string }) {
  const t = useAdminLanguage();
  const [raw, setRaw] = useState('');
  const text = splitList(raw).join('\n') === value.join('\n') ? raw : value.join(', ');
  return (
    <Field
      label={label}
      value={text}
      placeholder={t('用逗号或空格分隔', 'Separate with commas or spaces')}
      change={(v) => {
        setRaw(v);
        change(splitList(v));
      }}
    />
  );
}
export function Localized({
  label,
  value,
  change,
  multiline,
}: Editor<Copy> & { label: string; multiline?: boolean }) {
  const t = useAdminLanguage();
  function field(key: keyof Copy, language: string) {
    return (
      <Field
        key={key}
        label={label + ' · ' + language}
        value={value[key] ?? ''}
        multiline={multiline}
        change={(v) => {
          const next = { ...value, [key]: v };
          if (!v && key !== 'en' && key !== 'zh-CN') delete next[key];
          change(next);
        }}
      />
    );
  }
  return (
    <div className="b-stack b-copy">
      <div className="b-pair">
        {field('zh-CN', '简中')}
        {field('en', 'EN')}
      </div>
      <details>
        <summary>{t('繁中、日语、韩语', 'Traditional Chinese, Japanese, Korean')}</summary>
        <div className="b-grid">
          {field('zh-TW', '繁中')}
          {field('ja', '日本語')}
          {field('ko', '한국어')}
        </div>
      </details>
    </div>
  );
}
export function DateRange<T extends { startsAt: string; endsAt: string }>({
  value,
  change,
}: Editor<T>) {
  const t = useAdminLanguage();
  function date(key: 'startsAt' | 'endsAt', name: string) {
    const d = value[key] && new Date(value[key]);
    const input =
      d && Number.isFinite(+d)
        ? new Date(+d - d.getTimezoneOffset() * 60000).toISOString().slice(0, 19)
        : '';
    return (
      <label className="admin-field">
        {name}
        <input
          className="admin-input"
          type="datetime-local"
          min="0001-01-01T00:00:00"
          max="9999-12-31T23:59:59"
          step={1}
          value={input}
          onChange={(e) => {
            const text = e.target.value;
            if (!text) return change({ ...value, [key]: '' });
            const date = new Date(text);
            if (!e.target.validity.valid || !Number.isFinite(+date)) return;
            change({ ...value, [key]: date.toISOString() });
          }}
        />
      </label>
    );
  }
  return (
    <div className="b-stack">
      <div className="b-pair">
        {date('startsAt', t('开始时间', 'Starts'))}
        {date('endsAt', t('结束时间', 'Ends'))}
      </div>
      {value.startsAt && value.endsAt && Date.parse(value.startsAt) >= Date.parse(value.endsAt) && (
        <p className="admin-danger">
          {t('结束时间必须晚于开始时间。', 'End time must be after start time.')}
        </p>
      )}
      <p className="admin-note">
        {t('按当前设备时区填写，留空表示不限制。', 'Use local time. Leave blank for no limit.')}{' '}
        {Intl.DateTimeFormat().resolvedOptions().timeZone}
      </p>
    </div>
  );
}

export function Section({
  title,
  hint,
  children,
  actions,
}: {
  title: string;
  hint?: string;
  children: ReactNode;
  actions?: ReactNode;
}) {
  return (
    <section className="b-section b-stack">
      <div className="admin-actions">
        <h2 className="mr-auto">{title}</h2>
        {actions}
      </div>
      {hint && <p className="admin-note">{hint}</p>}
      {children}
    </section>
  );
}
export function Badge({ enabled }: { enabled: boolean }) {
  const t = useAdminLanguage();
  return (
    <span className="admin-badge" data-tone={enabled ? 'success' : undefined}>
      {enabled ? t('已启用', 'On') : t('已停用', 'Off')}
    </span>
  );
}

export function Dialog({
  title,
  close,
  busy,
  children,
}: {
  title: string;
  close: () => void;
  busy: boolean;
  children: ReactNode;
}) {
  const ref = useRef<HTMLDialogElement>(null);
  const t = useAdminLanguage();
  useEffect(() => {
    const node = ref.current!;
    node.showModal();
    return () => node.close();
  }, []);
  return (
    <dialog
      className="admin-modal b-dialog"
      ref={ref}
      onCancel={(e) => {
        e.preventDefault();
        if (!busy) close();
      }}
      aria-label={title}
    >
      <div className="admin-heading">
        <h2>{title}</h2>
        <button
          className="admin-button admin-icon admin-ghost"
          disabled={busy}
          onClick={close}
          aria-label={t('关闭', 'Close')}
        >
          <X size={16} />
        </button>
      </div>
      <fieldset disabled={busy} className="b-stack">
        {children}
      </fieldset>
    </dialog>
  );
}

export function Rows<T>({
  title,
  hint,
  value,
  change,
  blank,
  identify,
  render,
  duplicate,
  locked,
}: Editor<T[]> & {
  title: string;
  hint?: string;
  blank: () => T;
  duplicate?: (item: T) => T;
  locked?: (item: T) => boolean;
  identify: (item: T) => { name: string; id: string; enabled?: boolean };
  render: (item: T, change: (item: T) => void) => ReactNode;
}) {
  const t = useAdminLanguage();
  const [active, setActive] = useState(0);
  const [filter, setFilter] = useState('');
  const index = Math.max(0, Math.min(active, value.length - 1));
  const item = value[index];
  function select(i: number) {
    setActive(i);
    setFilter('');
  }
  function add(newItem: T) {
    change([...value, newItem]);
    select(value.length);
  }
  function move(to: number) {
    const rows = [...value];
    rows.splice(to, 0, ...rows.splice(index, 1));
    change(rows);
    select(to);
  }
  function remove() {
    const { id, name } = identify(item);
    if (!window.confirm(t('从草稿中移除', 'Remove from draft') + ' “' + (name || id) + '” ?'))
      return;
    change(value.filter((_, i) => i !== index));
    select(Math.max(index - 1, 0));
  }
  const list = value
    .map((it, i) => ({ ...identify(it), i }))
    .filter(({ id, name }) =>
      (id + ' ' + name).toLowerCase().includes(filter.trim().toLowerCase()),
    );
  return (
    <Section
      title={title + ' · ' + value.length}
      hint={hint}
      actions={
        <button className="admin-button" onClick={() => add(blank())}>
          <Plus size={14} />
          {t('新增', 'Add')}
        </button>
      }
    >
      {value.length === 0 ? (
        <div className="admin-empty">
          {t('尚无配置，请点击新增。', 'Click Add to create the first entry.')}
        </div>
      ) : (
        <div className="b-rows">
          <aside className="b-stack">
            {value.length > 5 && (
              <input
                className="admin-input"
                value={filter}
                aria-label={t('查找条目', 'Find item')}
                placeholder={t('搜索名称或标识', 'Find name or ID')}
                onChange={(e) => setFilter(e.target.value)}
              />
            )}
            <div className="b-list">
              {list.map(({ i, id, name, enabled }) => (
                <button key={i} aria-pressed={i === index} onClick={() => setActive(i)}>
                  <span className="admin-actions">
                    <strong className="mr-auto">
                      {i + 1} · {name || id || t('未命名', 'Untitled')}
                    </strong>
                    {enabled !== undefined && <Badge enabled={enabled} />}
                  </span>
                  {id && id !== name && <span className="admin-subtle">{id}</span>}
                </button>
              ))}
              {!list.length && (
                <span className="admin-subtle">{t('未找到匹配项', 'No matches')}</span>
              )}
            </div>
          </aside>
          <div className="b-stack" key={index}>
            <div className="admin-actions">
              <b className="mr-auto">
                {index + 1} / {value.length} · {identify(item).id}
              </b>
              <button
                className="admin-button admin-icon"
                disabled={!index}
                title={t('上移', 'Move up')}
                aria-label={t('上移', 'Move up')}
                onClick={() => move(index - 1)}
              >
                <ArrowUp size={15} />
              </button>
              <button
                className="admin-button admin-icon"
                disabled={index === value.length - 1}
                title={t('下移', 'Move down')}
                aria-label={t('下移', 'Move down')}
                onClick={() => move(index + 1)}
              >
                <ArrowDown size={15} />
              </button>
              {duplicate && (
                <button
                  className="admin-button"
                  onClick={() => add(duplicate(structuredClone(item)))}
                >
                  <CopyPlus size={14} />
                  {t('复制', 'Duplicate')}
                </button>
              )}
              <button
                className="admin-button admin-danger"
                disabled={locked?.(item)}
                onClick={remove}
              >
                <Trash2 size={14} />
                {t('移除', 'Remove')}
              </button>
            </div>
            {render(item, (next) => change(value.map((v, i) => (i === index ? next : v))))}
          </div>
        </div>
      )}
    </Section>
  );
}

export function fields<T>(value: T, change: (next: T) => void) {
  return <K extends keyof T>(key: K): Editor<T[K]> => ({
    value: value[key],
    change: (next) => change({ ...value, [key]: next }),
  });
}
