import { MAX_DAYS, MAX_HOURS, DAILY_WAIT_HOURS, maxGoal } from '@/lib/billing-constraints';
import type {
  AdminConfig,
  Audience,
  BillingConfig,
  Campaign,
  Task,
  Trigger,
  Variant,
  Wall,
} from '@/api-client/billing';
import { useAdminLanguage } from '../admin-language';
import { Limits, noLimit } from './catalog';
import {
  Check,
  DateRange,
  Field,
  Multi,
  Num,
  Rows,
  Section,
  Select,
  Localized,
  List,
  caption,
  emptyCopy,
  fields,
  options,
  platforms,
  products,
  type Choice,
  type Editor,
} from './controls';

const everyone = (): Audience => ({
  platforms: [],
  countries: [],
  tags: [],
  minBuild: 0,
  maxBuild: 0,
  customer: 'all',
  newDays: 7,
});
function Targeting({ value, change }: Editor<Audience>) {
  const t = useAdminLanguage();
  const field = fields(value, change);
  return (
    <Section
      title={t('受众分群', 'Target audience')}
      hint={t(
        '平台、国家和标签留空表示不限。构建号边界设为 0 表示不限。',
        'Leave platforms, countries or tags empty to match all. A zero build limit is unbounded.',
      )}
    >
      <Multi label={t('平台', 'Platforms')} choices={platforms} {...field('platforms')} />
      <div className="b-pair">
        <Select
          {...field('customer')}
          label={t('用户类型', 'Customer type')}
          choices={[
            ['all', t('所有人', 'Everyone')],
            ['new', t('新用户', 'New')],
            ['returning', t('老用户', 'Returning')],
            ['member', t('会员', 'Members')],
            ['nonmember', t('非会员', 'Non-members')],
            ['paid', t('已付费', 'Paying')],
            ['unpaid', t('未付费', 'Never paid')],
          ]}
        />
        <Num
          label={t('新用户判定天数', 'New user window in days')}
          max={MAX_DAYS}
          {...field('newDays')}
        />
        <List
          label={t('国家代码（如 CN, US）', 'Country codes (CN, US)')}
          {...field('countries')}
        />
        <List label={t('账号标签', 'Account tags')} {...field('tags')} />
        <Num label={t('最低构建号', 'Minimum build')} {...field('minBuild')} />
        <Num label={t('最高构建号', 'Maximum build')} {...field('maxBuild')} />
      </div>
    </Section>
  );
}
const blankTask = (): Task => ({
  id: '',
  enabled: false,
  name: emptyCopy(),
  description: emptyCopy(),
  event: 'checkin',
  credits: 1,
  expiresDays: 0,
  repeat: 'once',
  goal: 1,
  waitHours: 0,
  limit: 0,
  days: 0,
  auto: false,
});
export function Rewards({ value, change }: Editor<BillingConfig>) {
  const t = useAdminLanguage();
  const field = fields(value, change);
  const events: Choice<Task['event']>[] = [
    ['checkin', t('签到', 'Check-in')],
    ['turn', t('推进剧情', 'Story turn')],
    ['ending', t('达成结局', 'Story ending')],
    ['invite_join', t('通过邀请加入', 'Joined by invitation')],
    ['friend_join', t('邀请好友注册', 'Invitee joined')],
    ['invite_qualified', t('受邀后达标', 'Qualified as invitee')],
    ['friend_qualified', t('邀请的好友达标', 'Invitee qualified')],
    ['friend_paid', t('好友付费', 'Friend paid')],
    ['image_shared', t('分享的图片被使用', 'Shared image reused')],
  ];
  return (
    <>
      <Section
        title={t('邀请与奖励规则', 'Invitation & reward rules')}
        hint={t(
          '达到邀请要求后，按下面配置的事件和任务发放奖励。上限为 0 表示不限。',
          'Rewards follow the events and tasks below. Set caps to 0 for no limit.',
        )}
      >
        <div className="b-grid">
          <Num
            label={t('受邀后达标期限（天）', 'Qualification window in days')}
            max={MAX_DAYS}
            {...field('inviteDays')}
          />
          <Num label={t('达标剧情回合数', 'Required turns')} {...field('inviteTurns')} />
          <Num
            label={t('填写邀请码时限（小时）', 'Enter invite code within hours')}
            max={MAX_HOURS}
            {...field('inviteHours')}
          />
          <Num
            label={t('单张图片奖励次数上限', 'Rewards per image')}
            {...field('rewardImageCap')}
          />
          <Num
            label={t('每月图片奖励次数上限', 'Monthly image reward cap')}
            {...field('rewardMonthlyCap')}
          />
          <Num
            label={t('图片奖励有效期（天）', 'Image reward expiry in days')}
            max={MAX_DAYS}
            {...field('rewardExpiryDays')}
          />
        </div>
      </Section>
      <Rows
        title={t('奖励任务', 'Reward tasks')}
        {...field('tasks')}
        blank={blankTask}
        duplicate={(v) => ({ ...v, id: '', enabled: false })}
        identify={(item) => ({ id: item.id, name: caption(item.name, t), enabled: item.enabled })}
        render={(task, set) => {
          const edit = fields(task, set);
          return (
            <>
              <div className="b-grid">
                <Field label={t('任务 ID', 'Task ID')} {...edit('id')} mono />
                <Check label={t('启用任务', 'Enabled')} {...edit('enabled')} />
                <Check label={t('自动发放', 'Grant automatically')} {...edit('auto')} />
              </div>
              <Localized label={t('名称', 'Name')} {...edit('name')} />
              <Localized label={t('任务说明', 'Description')} multiline {...edit('description')} />
              <div className="b-grid">
                <Select<Task['event']>
                  label={t('触发事件', 'Event')}
                  choices={events}
                  value={task.event}
                  change={(event) =>
                    set({ ...task, event, goal: maxGoal({ ...task, event }) === 1 ? 1 : task.goal })
                  }
                />
                <Select<Task['repeat']>
                  label={t('奖励频率', 'Frequency')}
                  choices={[
                    ['once', t('一次', 'Once')],
                    ['daily', t('每天', 'Daily')],
                    ['each', t('按对象', 'Per object')],
                  ]}
                  value={task.repeat}
                  change={(repeat) =>
                    set({
                      ...task,
                      repeat,
                      goal: maxGoal({ ...task, repeat }) === 1 ? 1 : task.goal,
                    })
                  }
                />
                <Num label={t('达标次数', 'Goal')} min={1} max={maxGoal(task)} {...edit('goal')} />
                <Num label={t('单次赠送积分', 'Credits per reward')} min={1} {...edit('credits')} />
                <Num
                  label={t('有效期（天）', 'Expiry in days')}
                  max={MAX_DAYS}
                  {...edit('expiresDays')}
                />
                <Num
                  label={t('等待期（小时）', 'Wait in hours')}
                  max={task.repeat === 'daily' ? DAILY_WAIT_HOURS : MAX_HOURS}
                  hint={
                    task.repeat === 'daily'
                      ? t(
                          '按 UTC 日期重置，等待不能跨日。',
                          'Resets at UTC midnight. Waits cannot carry over.',
                        )
                      : undefined
                  }
                  {...edit('waitHours')}
                />
                <Num label={t('限领次数', 'Claim cap')} {...edit('limit')} />
                <Num
                  label={t('限领周期（天）', 'Claim window in days')}
                  max={MAX_DAYS}
                  {...edit('days')}
                />
              </div>
              <p className="admin-note">
                {t(
                  '限领次数和周期须同时填写，均为 0 表示不限。按对象发放时达标次数须为 1。',
                  'Set a claim cap and window together, or set both to zero. Per-object rewards require a goal of 1.',
                )}
              </p>
            </>
          );
        }}
      />
    </>
  );
}
const blankCampaign = (): Campaign => ({
  id: '',
  enabled: false,
  label: emptyCopy(),
  startsAt: '',
  endsAt: '',
  audience: everyone(),
  skus: [],
  bonus: 0,
  bonusPercent: 0,
  limit: noLimit(),
});
export function Campaigns({ value, change }: Editor<BillingConfig>) {
  const t = useAdminLanguage();
  const config = fields(value, change);
  return (
    <Rows
      title={t('促销活动', 'Campaigns')}
      hint={t(
        '关联的 SKU 仅在活动有效且命中受众时展示，停用活动会使专属商品下架。降价请使用独立 SKU 和真实渠道价格。固定赠送与比例赠送相加。',
        'Linked SKUs appear only during matching campaigns. Disabling a campaign hides its exclusive SKUs. Discounts require a separate SKU with a real store price. Fixed and percentage bonuses add up.',
      )}
      {...config('campaigns')}
      blank={blankCampaign}
      duplicate={(v) => ({ ...v, id: '', enabled: false })}
      identify={(c) => ({ name: caption(c.label, t), id: c.id, enabled: c.enabled })}
      render={(c, set) => {
        const field = fields(c, set);
        return (
          <>
            <div className="b-pair">
              <Field label={t('活动 ID', 'Campaign ID')} {...field('id')} mono />
              <Check label={t('启用活动', 'Enabled')} {...field('enabled')} />
            </div>
            <Localized label={t('促销文案', 'Promotion label')} {...field('label')} />
            <DateRange value={c} change={set} />
            <Multi
              label={t('参与商品（至少一项）', 'Eligible products (choose at least one)')}
              choices={products(value, t)}
              {...field('skus')}
            />
            <div className="b-pair">
              <Num label={t('固定赠送积分', 'Fixed bonus credits')} {...field('bonus')} />
              <Num
                label={t('赠送百分比', 'Bonus %')}
                {...field('bonusPercent')}
                decimal
                max={10000}
              />
            </div>
            <Limits title={t('活动参与条件', 'Participation limits')} {...field('limit')} />
            <Targeting {...field('audience')} />
          </>
        );
      }}
    />
  );
}

const blankVariant = (): Variant => ({
  id: '',
  weight: 100,
  title: emptyCopy(),
  subtitle: emptyCopy(),
  cta: emptyCopy(),
  layout: 'cards',
  skus: [],
  preferred: '',
  recommended: '',
  maxItems: 0,
});
const blankWall = (): Wall => ({
  id: '',
  enabled: false,
  triggers: ['store'],
  actions: [],
  threshold: 0,
  audience: everyone(),
  startsAt: '',
  endsAt: '',
  variants: [{ ...blankVariant(), id: 'default' }],
});
function Variants({ value, change, catalog }: Editor<Variant[]> & { catalog: Choice[] }) {
  const t = useAdminLanguage();
  const total = value.reduce((n, v) => n + v.weight, 0);
  return (
    <Rows
      title={t('实验分组', 'Variants')}
      hint={t(
        '至少保留一组。分流比例按组权重占比计算，新增实验请使用新 ID。',
        'Keep at least one variant. Traffic is proportional to weight. Use a new ID for each experiment.',
      )}
      value={value}
      change={change}
      blank={blankVariant}
      duplicate={(v) => ({ ...v, id: '' })}
      identify={(v) => ({
        id: v.id,
        name: (total ? ((100 * v.weight) / total).toFixed(1) : '0') + '% · ' + caption(v.title, t),
      })}
      render={(v, set) => {
        const edit = fields(v, set);
        const choices: Choice[] = [
          ['', t('不指定', 'None')],
          ...catalog.filter(([id]) => !v.skus.length || v.skus.includes(id)),
        ];
        return (
          <>
            <div className="b-pair">
              <Field label={t('分组 ID', 'Variant ID')} {...edit('id')} mono />
              <Num label={t('权重', 'Weight')} min={1} {...edit('weight')} />
              <Select
                label={t('布局', 'Layout')}
                choices={[
                  ['cards', t('卡片', 'Cards')],
                  ['list', t('列表', 'List')],
                  ['compact', t('紧凑', 'Compact')],
                ]}
                {...edit('layout')}
              />
              <Num
                label={t('最多展示数量，0 为不限', 'Item limit, 0 for all')}
                {...edit('maxItems')}
              />
            </div>
            <Localized label={t('标题', 'Title')} {...edit('title')} />
            <Localized label={t('副标题', 'Subtitle')} {...edit('subtitle')} />
            <Localized label={t('行动按钮', 'Call to action')} {...edit('cta')} />
            <Multi
              label={t('展示商品', 'Shown products')}
              choices={catalog}
              hint={t(
                '按勾选顺序选择商品，不选表示全部。',
                'Select products in order, or leave empty for all.',
              )}
              value={v.skus}
              change={(skus) =>
                set({
                  ...v,
                  skus,
                  preferred: !skus.length || skus.includes(v.preferred) ? v.preferred : '',
                  recommended: !skus.length || skus.includes(v.recommended) ? v.recommended : '',
                })
              }
            />
            {v.skus.length > 0 && <p className="admin-note">{v.skus.join(' → ')}</p>}
            <div className="b-pair">
              <Select
                label={t('默认选中', 'Preselected')}
                {...edit('preferred')}
                choices={choices}
              />
              <Select
                label={t('标记推荐', 'Recommended')}
                {...edit('recommended')}
                choices={choices}
              />
            </div>
          </>
        );
      }}
    />
  );
}

export function Walls({
  value,
  change,
  results,
}: Editor<BillingConfig> & { results: AdminConfig['experiments'] }) {
  const t = useAdminLanguage();
  const config = fields(value, change);
  const triggers: Choice<Trigger>[] = [
    ['store', t('打开商店', 'Store')],
    ['insufficient', t('积分不足', 'Insufficient credits')],
    ['membership', t('需要会员', 'Membership required')],
    ['low', t('低余额', 'Low balance')],
    ['manual', t('手动触发', 'Manual')],
  ];
  return (
    <>
      <Rows
        {...config('walls')}
        title={t('付费墙与实验', 'Paywalls & experiments')}
        hint={t(
          '可按触发场景、时间和受众组合投放，使用上下箭头调整匹配顺序。',
          'Target by trigger, date and audience. Reorder walls to control matching priority.',
        )}
        blank={blankWall}
        duplicate={(v) => ({ ...v, id: '', enabled: false })}
        identify={(w) => ({
          id: w.id,
          name: w.variants.length + ' ' + t('个分组', 'variants'),
          enabled: w.enabled,
        })}
        render={(w, set) => {
          const field = fields(w, set);
          return (
            <>
              <div className="b-grid">
                <Field label={t('付费墙 ID', 'Wall ID')} {...field('id')} mono />
                <Check label={t('启用付费墙', 'Enabled')} {...field('enabled')} />
                <Num
                  label={t('低余额阈值（积分）', 'Low balance threshold')}
                  {...field('threshold')}
                />
              </div>
              <Multi
                label={t('触发场景（至少一项）', 'Triggers (choose at least one)')}
                choices={triggers}
                {...field('triggers')}
              />
              <Multi
                label={t('计费项目', 'Actions')}
                hint={t('留空表示不限项目。', 'Leave empty for all actions.')}
                choices={options(value.actions, t)}
                {...field('actions')}
              />
              <DateRange value={w} change={set} />
              <Targeting {...field('audience')} />
              <Variants {...field('variants')} catalog={products(value, t)} />
            </>
          );
        }}
      />
      <Section
        title={t('实验表现', 'Experiment results')}
        hint={t(
          '统计当前线上版本的去重用户数，购买转化率按购买人数除以展示人数计算。',
          'Unique users in the live version. Conversion is buyers divided by viewers.',
        )}
      >
        {!results.length ? (
          <div className="admin-empty">{t('暂无统计', 'No experiment data yet')}</div>
        ) : (
          <div className="b-scroll">
            <table className="b-table">
              <thead>
                <tr>
                  <th>{t('付费墙', 'Wall')}</th>
                  <th>{t('分组', 'Variant')}</th>
                  <th>{t('展示', 'Views')}</th>
                  <th>{t('选择', 'Selections')}</th>
                  <th>{t('购买', 'Purchases')}</th>
                  <th>{t('购买转化率', 'Purchase rate')}</th>
                </tr>
              </thead>
              <tbody>
                {results.map((r, i) => (
                  <tr key={i}>
                    <td>{r.wall}</td>
                    <td>{r.variant}</td>
                    <td>{r.views}</td>
                    <td>{r.selections}</td>
                    <td>{r.purchases}</td>
                    <td>{r.views ? ((100 * r.purchases) / r.views).toFixed(2) + '%' : '—'}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </Section>
    </>
  );
}
