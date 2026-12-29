import { useState } from 'react';
import { ArrowUp, Copy, Plus, Trash2, X } from 'lucide-react';
import {
  categories,
  channels,
  emptyAudience,
  events,
  platforms,
  targets,
  triggers,
  type Audience,
  type Campaign,
  type Variant,
} from '@/api-client/outreach';
import { uiLocales } from '@/lib/i18n/config';
import { useAdminLanguage } from '../admin-language';
import { Block, Check, Choices, DateTime, label, List, NumberField, Select, Text } from './fields';
import { Templates } from './templates';

export function newCampaign(manual: boolean): Campaign {
  return {
    id: 'campaign-' + crypto.randomUUID(),
    name: '',
    enabled: false,
    priority: 'p2',
    category: 'reading',
    trigger: manual ? 'manual' : 'visit',
    cancelEvents: [],
    delays: [0],
    days: 1,
    scheduledAt: '',
    localTime: '10:00',
    startAt: '',
    endAt: '',
    audience: { ...emptyAudience },
    channels: ['push', 'inbox'],
    strategy: 'all',
    cooldownHours: 24,
    emailFollowupHours: 0,
    variants: [
      {
        id: 'A',
        weight: 100,
        target: 'home',
        targetId: '',
        templates: { en: { title: '', body: '' } },
      },
    ],
  };
}

function AudienceFields({ a, patch }: { a: Audience; patch: (fields: Partial<Audience>) => void }) {
  const t = useAdminLanguage();
  const fields = [
    ['minAgeDays', t('注册天数下限', 'Min. account age (days)')],
    ['maxAgeDays', t('注册天数上限', 'Max. account age (days)')],
    ['minInactiveDays', t('未活跃天数下限', 'Min. inactive days')],
    ['maxInactiveDays', t('未活跃天数上限', 'Max. inactive days')],
    ['minIdleHours', t('闲置小时下限', 'Min. idle hours')],
    ['maxIdleHours', t('闲置小时上限', 'Max. idle hours')],
    ['minTurns', t('互动与续写轮数下限', 'Min. story and continuation turns')],
    ['maxTurns', t('互动与续写轮数上限', 'Max. story and continuation turns')],
    ['minReads', t('最少阅读次数', 'Min. reads')],
    ['minStories', t('最少故事与续写数', 'Min. stories and continuations')],
  ] as const;
  return (
    <Block
      title={t('目标人群', 'Audience')}
      note={t(
        '多选项留空代表不限。上限填 0 表示不限。国家、标签和用户 ID 用逗号或空格分隔。',
        'Empty selections and zero upper bounds are unrestricted. Separate countries, tags and user IDs with commas or spaces.',
      )}
    >
      <Choices
        title={t('设备平台', 'Platforms')}
        selected={a.platforms}
        values={platforms}
        onChange={(platforms) => patch({ platforms })}
        t={t}
      />
      <fieldset>
        <legend className="mb-1.5 text-xs">{t('界面语言', 'Languages')}</legend>
        <div className="admin-actions">
          {uiLocales.map(([code, name]) => (
            <Check
              key={code}
              title={name}
              checked={a.locales.includes(code)}
              onChange={(on) =>
                patch({ locales: on ? [...a.locales, code] : a.locales.filter((x) => x !== code) })
              }
            />
          ))}
        </div>
      </fieldset>
      <Choices
        title={t('用户阶段', 'Lifecycle stages')}
        selected={a.stages ?? []}
        values={['S1', 'S2', 'S3', 'S4', 'S5', 'S6']}
        onChange={(stages) => patch({ stages })}
        t={t}
      />
      <div className="out-grid">
        <Select
          title={t('付费状态', 'Payment status')}
          values={['any', 'free', 'paid', 'subscriber', 'expired'] as const}
          value={a.customer}
          onChange={(customer) => patch({ customer })}
          t={t}
        />
        <List
          title={t('国家或地区', 'Countries or regions')}
          values={a.countries}
          onChange={(countries) => patch({ countries })}
          placeholder="US, JP"
        />
        <List
          title={t('钱包标签', 'Wallet tags')}
          values={a.tags ?? []}
          onChange={(tags) => patch({ tags })}
        />
        <List
          title={t('指定用户 ID', 'User IDs')}
          values={a.userIds}
          onChange={(userIds) => patch({ userIds })}
        />
      </div>
      <div>
        <Check
          title={t('仅试用用户', 'Trial users only')}
          checked={!!a.trialOnly}
          onChange={(trialOnly) => patch({ trialOnly })}
        />
      </div>
      <div className="out-grid out-grid-small">
        {fields.map(([key, title]) => (
          <NumberField
            title={title}
            key={key}
            value={a[key] ?? 0}
            onChange={(v) => patch({ [key]: v })}
          />
        ))}
      </div>
    </Block>
  );
}

function Variants({ items, change }: { items: Variant[]; change: (items: Variant[]) => void }) {
  const t = useAdminLanguage();
  const [index, select] = useState(0);
  const at = Math.min(index, items.length - 1);
  const current = items[at];
  const total = items.reduce((sum, item) => sum + item.weight, 0);
  const patch = (fields: Partial<Variant>) =>
    change(items.map((item, i) => (i === at ? { ...item, ...fields } : item)));
  return (
    <Block
      title={t('分流、文案与跳转', 'Variants, copy and destination')}
      note={
        t(
          '按权重分流。每个版本可设置不同的跳转和文案。变量',
          'Traffic is split by weight. Variants may have different copy and destinations. Variables',
        ) + ' {{days}} · {{title}} · {{amount}}'
      }
    >
      <div className="admin-actions">
        {items.map((v, i) => (
          <button
            key={i}
            className={'admin-button ' + (i === at ? 'admin-primary' : '')}
            onClick={() => select(i)}
          >
            {v.id} · {total ? Math.round((1000 * v.weight) / total) / 10 : 0}%
          </button>
        ))}
        <button
          className="admin-button"
          onClick={() => {
            let i = items.length;
            const id = () => (i < 26 ? String.fromCharCode(65 + i) : 'V' + i);
            while (items.some((v) => v.id === id())) i++;
            change([...items, { ...current, id: id() }]);
            select(items.length);
          }}
        >
          <Copy size={14} />
          {t('复制为新版本', 'Duplicate variant')}
        </button>
        {items.length > 1 && (
          <button
            className="admin-button admin-danger"
            onClick={() => {
              if (!confirm(t('删除分流版本？', 'Remove this variant?') + ' ' + current.id)) return;
              change(items.filter((_, i) => i !== at));
              select(0);
            }}
          >
            <Trash2 size={14} />
            {t('删除版本', 'Remove variant')}
          </button>
        )}
      </div>
      <div className="out-grid">
        <Text
          title={t('版本 ID', 'Variant ID')}
          value={current.id}
          onChange={(id) => patch({ id })}
        />
        <NumberField
          title={t('权重', 'Weight')}
          min={1}
          value={current.weight}
          onChange={(weight) => patch({ weight })}
        />
        <Select
          title={t('点击后打开', 'Open on click')}
          values={targets}
          value={current.target}
          onChange={(target) => patch({ target, targetId: '' })}
          t={t}
        />
        {(current.target === 'book' || current.target === 'story') && (
          <Text
            title={
              current.target === 'book'
                ? t('书籍 ID', 'Book ID')
                : t('故事 ID 或存档 ID', 'Story or save ID')
            }
            value={current.targetId}
            onChange={(targetId) => patch({ targetId })}
          />
        )}
      </div>
      <Templates key={at} data={current.templates} onChange={(templates) => patch({ templates })} />
    </Block>
  );
}

export function CampaignEditor({
  value: c,
  change,
}: {
  value: Campaign;
  change: (campaign: Campaign) => void;
}) {
  const t = useAdminLanguage();
  const patch = (fields: Partial<Campaign>) => change({ ...c, ...fields });
  const scheduled = c.trigger === 'scheduled';
  const manual = ['manual', 'offer', 'update'].includes(c.trigger);
  const local = [
    'daily',
    'reading_reminder',
    'inactive',
    'story_idle',
    'subscription_expiring',
    'credits_expiring',
    'first_offer',
  ].includes(c.trigger);
  const zone = Intl.DateTimeFormat().resolvedOptions().timeZone;
  return (
    <div className="grid min-w-0 gap-4">
      <Block
        title={t('触发与排期', 'Trigger and schedule')}
        note={
          t(
            '生效、结束和指定时间按当前后台时区填写',
            'Enter start, end and scheduled times in your admin time zone',
          ) +
          ' · ' +
          zone
        }
      >
        <div className="admin-actions justify-between">
          <Check
            title={t('启用活动', 'Enable campaign')}
            checked={c.enabled}
            onChange={(enabled) => patch({ enabled })}
          />
          <code className="admin-subtle">{c.id}</code>
        </div>
        <div className="out-grid">
          <Text
            title={t('活动名称', 'Campaign name')}
            value={c.name}
            onChange={(name) => patch({ name })}
          />
          <Select
            title={t('类别', 'Category')}
            values={categories}
            value={c.category}
            onChange={(category) => patch({ category })}
            t={t}
          />
          <Select
            title={t('优先级', 'Priority')}
            values={['p0', 'p1', 'p2'] as const}
            value={c.priority}
            onChange={(priority) => patch({ priority })}
            t={t}
          />
          <Select
            title={t('触发条件', 'Trigger')}
            values={triggers}
            value={c.trigger}
            onChange={(trigger) =>
              patch({ trigger, scheduledAt: trigger === 'scheduled' ? c.scheduledAt : '' })
            }
            t={t}
          />
          <DateTime
            title={t('生效时间', 'Starts')}
            value={c.startAt}
            onChange={(startAt) => patch({ startAt })}
          />
          <DateTime
            title={t('结束时间', 'Ends')}
            value={c.endAt}
            onChange={(endAt) => patch({ endAt })}
          />
          {scheduled && (
            <DateTime
              title={t('指定发送时间', 'Send at')}
              value={c.scheduledAt}
              onChange={(scheduledAt) => patch({ scheduledAt })}
            />
          )}
          {local && (
            <Text
              type="time"
              title={t('用户当地时间', 'Recipient local time')}
              value={c.localTime}
              onChange={(localTime) => patch({ localTime })}
            />
          )}
          {local && (
            <NumberField
              title={t('触发阈值（天）', 'Day threshold')}
              value={c.days}
              onChange={(days) => patch({ days })}
            />
          )}
        </div>
        <div className="out-grid out-grid-small">
          {c.delays.map((minutes, i) => (
            <div key={i} className="flex items-end gap-1">
              <NumberField
                title={t('延迟分钟 · 第 ', 'Delay in minutes · #') + (i + 1)}
                value={minutes}
                onChange={(v) => patch({ delays: c.delays.map((a, j) => (i === j ? v : a)) })}
              />
              {c.delays.length > 1 && (
                <button
                  className="admin-button admin-icon admin-ghost"
                  aria-label={t('移除延迟', 'Remove delay')}
                  onClick={() => patch({ delays: c.delays.filter((_, j) => i !== j) })}
                >
                  <X size={14} />
                </button>
              )}
            </div>
          ))}
          <button
            className="admin-button self-end"
            onClick={() => patch({ delays: [...c.delays, Math.max(0, ...c.delays) + 60] })}
          >
            <Plus size={14} />
            {t('添加触达轮次', 'Add follow-up')}
          </button>
        </div>
        <details className="out-disclosure" open={c.cancelEvents.length > 0}>
          <summary>
            {t('取消条件', 'Cancellation events')} · {c.cancelEvents.length}
          </summary>
          <div className="mt-3">
            <Choices
              title={t(
                '发生以下任一事件时取消待发消息',
                'Cancel pending deliveries after any of these events',
              )}
              selected={c.cancelEvents}
              values={events}
              onChange={(cancelEvents) => patch({ cancelEvents })}
              t={t}
            />
          </div>
        </details>
        {c.priority === 'p0' && (
          <p className="admin-warning">
            {t(
              'P0 活动不受免打扰时段及每日、每周频控限制。',
              'P0 campaigns bypass quiet hours and daily and weekly caps.',
            )}
          </p>
        )}
        {manual && (
          <p className="admin-note">
            {t(
              '手动活动发布配置后仍需估算并确认群发。',
              'Manual campaigns need a separate estimate and launch after publishing.',
            )}
          </p>
        )}
      </Block>
      <AudienceFields
        a={c.audience}
        patch={(fields) => patch({ audience: { ...c.audience, ...fields } })}
      />
      <Block
        title={t('渠道与频率', 'Channels and frequency')}
        note={t(
          '渠道顺序从左到右。用户的订阅偏好始终优先。',
          'Channels run from left to right. User preferences always apply.',
        )}
      >
        <Choices
          title={t('启用渠道', 'Enabled channels')}
          values={channels}
          selected={c.channels}
          onChange={(channels) => patch({ channels })}
          t={t}
        />
        <div className="admin-actions">
          {c.channels.map((ch, i) => (
            <button
              key={ch}
              className="admin-button"
              disabled={i === 0}
              title={t('向前移动', 'Move earlier')}
              onClick={() => {
                const next = [...c.channels];
                [next[i - 1], next[i]] = [next[i], next[i - 1]];
                patch({ channels: next });
              }}
            >
              {i + 1} · {label(ch, t)}
              {i > 0 && <ArrowUp className="-rotate-90" size={12} />}
            </button>
          ))}
        </div>
        <Select
          title={t('投递方式', 'Delivery strategy')}
          values={['all', 'fallback'] as const}
          value={c.strategy}
          onChange={(strategy) => patch({ strategy })}
          t={t}
        />
        <div className="out-grid">
          <NumberField
            title={t('同一活动冷却时间（小时）', 'Campaign cooldown (hours)')}
            value={c.cooldownHours}
            onChange={(cooldownHours) => patch({ cooldownHours })}
          />
          <NumberField
            title={t(
              '未打开后补发邮件（小时，0 关闭）',
              'Email after unopened (hours, 0 disables)',
            )}
            value={c.emailFollowupHours}
            onChange={(emailFollowupHours) => patch({ emailFollowupHours })}
          />
        </div>
        {!!c.emailFollowupHours && (!c.channels.includes('email') || c.channels.length < 2) && (
          <p className="admin-danger" role="alert">
            {t(
              '邮件补发需同时选择邮件和其他渠道。',
              'Select email and at least one other channel for follow-up.',
            )}
          </p>
        )}
        {c.delays.some((v, i) => i > 0 && v - c.delays[i - 1] < c.cooldownHours * 60) && (
          <p className="admin-warning">
            {t(
              '相邻轮次间隔小于冷却时间，后续消息可能被跳过。',
              'Some follow-ups may be skipped because their intervals are shorter than the cooldown.',
            )}
          </p>
        )}
      </Block>
      <Variants items={c.variants} change={(variants) => patch({ variants })} />
    </div>
  );
}
