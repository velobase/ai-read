import {
  channels,
  platforms,
  type AdminOutreachSnapshot,
  type OutreachConfig,
} from '@/api-client/outreach';
import { useAdminLanguage } from '../admin-language';
import { Block, Check, label, NumberField, Select, Text } from './fields';
import { Templates } from './templates';

type Props = { config: OutreachConfig; patch: (changes: Partial<OutreachConfig>) => void };

export function PrimerEditor({ config: { primer: p }, patch }: Props) {
  const t = useAdminLanguage();
  const change = (fields: Partial<typeof p>) => patch({ primer: { ...p, ...fields } });
  return (
    <div className="grid gap-4">
      <Block
        title={t('系统通知权限引导', 'Permission prompt')}
        note={t(
          '客户端先展示以下说明。用户点允许后，才会请求系统权限。手动模式保留设置页入口。',
          'The app asks for OS permission only after the reader accepts. Manual mode keeps the option in settings.',
        )}
      >
        <div>
          <Check
            title={t('启用权限引导', 'Enable prompt')}
            checked={p.enabled}
            onChange={(enabled) => change({ enabled })}
          />
        </div>
        <div className="out-grid">
          <Select
            title={t('展示时机', 'When to prompt')}
            values={['manual', 'login', 'visit', 'read', 'story'] as const}
            value={p.trigger}
            onChange={(trigger) => change({ trigger })}
            t={t}
          />
          <NumberField
            title={t('下次提醒间隔（天）', 'Prompt cooldown (days)')}
            value={p.cooldownDays}
            onChange={(cooldownDays) => change({ cooldownDays })}
          />
        </div>
      </Block>
      <Block title={t('权限说明与按钮', 'Prompt copy and actions')}>
        <Templates data={p.templates} primer onChange={(templates) => change({ templates })} />
      </Block>
    </div>
  );
}

function DeliveryPolicy({ config: { policy }, patch }: Props) {
  const t = useAdminLanguage();
  const update = (fields: Partial<OutreachConfig['policy']>) =>
    patch({ policy: { ...policy, ...fields } });
  return (
    <>
      <Block
        title={t('P1 免打扰与冷却', 'P1 quiet hours and cooldown')}
        note={t(
          '按用户当地时区计算。起止时间相同时，关闭该时段限制。',
          'Quiet hours use each recipient’s local time. Set equal start and end times to disable them.',
        )}
      >
        <div className="out-grid">
          <Text
            title={t('P1 免打扰开始', 'P1 quiet hours start')}
            type="time"
            value={policy.p1QuietStart}
            onChange={(p1QuietStart) => update({ p1QuietStart })}
          />
          <Text
            title={t('P1 免打扰结束', 'P1 quiet hours end')}
            type="time"
            value={policy.p1QuietEnd}
            onChange={(p1QuietEnd) => update({ p1QuietEnd })}
          />
          <NumberField
            title={t('P1 冷却时间（小时）', 'P1 cooldown (hours)')}
            value={policy.p1CooldownHours}
            onChange={(p1CooldownHours) => update({ p1CooldownHours })}
          />
        </div>
      </Block>
      <Block
        title={t('触达上限和连续未打开处理', 'Contact limits and consecutive unopened messages')}
      >
        <div className="out-grid">
          <NumberField
            title={t('注册首周触达上限', 'First-week limit')}
            value={policy.firstWeekLimit}
            onChange={(firstWeekLimit) => update({ firstWeekLimit })}
          />
          <NumberField
            title={t('每周邮件上限', 'Weekly email limit')}
            value={policy.weeklyEmailLimit}
            onChange={(weeklyEmailLimit) => update({ weeklyEmailLimit })}
          />
          <NumberField
            title={t(
              '连续未打开多少次后降频',
              'Reduce frequency after this many unopened messages',
            )}
            value={policy.slowAfter}
            onChange={(slowAfter) => update({ slowAfter })}
          />
          <NumberField
            title={t('连续未打开多少次后暂停', 'Pause after this many unopened messages')}
            value={policy.pauseAfter}
            onChange={(pauseAfter) => update({ pauseAfter })}
          />
          <NumberField
            title={t('暂停天数', 'Pause duration (days)')}
            value={policy.pauseDays}
            onChange={(pauseDays) => update({ pauseDays })}
          />
        </div>
        <div className="admin-actions">
          <Check
            title={t('避免重复发送相同内容', 'Avoid sending identical content')}
            checked={policy.noRepeat}
            onChange={(noRepeat) => update({ noRepeat })}
          />
          <Check
            title={t('推送到所有已订阅设备', 'Push to all subscribed devices')}
            checked={policy.allDevices}
            onChange={(allDevices) => update({ allDevices })}
          />
        </div>
      </Block>
    </>
  );
}

export function Policies({
  config: c,
  patch,
  readiness,
}: Props & { readiness: AdminOutreachSnapshot['readiness'] }) {
  const t = useAdminLanguage();
  return (
    <div className="grid gap-4">
      <Block
        title={t('总开关与渠道', 'Availability and channels')}
        note={t(
          '下方状态仅表示服务端配置是否就绪。真实送达情况请查看投递记录。',
          'Readiness indicates server configuration. See delivery records for actual delivery status.',
        )}
      >
        <div className="admin-actions">
          {([...platforms, 'email'] as const).map((p) => (
            <span className="admin-badge" key={p} data-tone={readiness[p] ? 'success' : 'warning'}>
              {label(p, t)} ·{' '}
              {readiness[p] ? t('已配置', 'Configured') : t('待配置', 'Not configured')}
            </span>
          ))}
        </div>
        <div>
          <Check
            title={t('启用运营触达', 'Enable outreach')}
            checked={c.enabled}
            onChange={(enabled) => patch({ enabled })}
          />
        </div>
        <div className="admin-actions">
          {channels.map((ch) => (
            <Check
              key={ch}
              title={label(ch, t)}
              checked={c.channels[ch]}
              onChange={(on) => patch({ channels: { ...c.channels, [ch]: on } })}
            />
          ))}
        </div>
        <div className="admin-actions">
          {platforms.map((p) => (
            <Check
              key={p}
              title={label(p, t)}
              checked={c.platforms[p]}
              onChange={(on) => patch({ platforms: { ...c.platforms, [p]: on } })}
            />
          ))}
        </div>
      </Block>
      <Block
        title={t('免打扰和频控', 'Quiet hours and frequency caps')}
        note={t(
          '按用户当地时区执行，开始和结束相同则不限制。次数上限填 0 表示不限。',
          'Quiet hours use the recipient’s time zone. Equal times disable quiet hours. Set caps to 0 for no limit.',
        )}
      >
        <div className="out-grid">
          <Text
            type="time"
            title={t('免打扰开始', 'Quiet hours start')}
            value={c.quietStart}
            onChange={(quietStart) => patch({ quietStart })}
          />
          <Text
            type="time"
            title={t('免打扰结束', 'Quiet hours end')}
            value={c.quietEnd}
            onChange={(quietEnd) => patch({ quietEnd })}
          />
          <NumberField
            title={t('每日次数上限', 'Daily limit')}
            value={c.dailyLimit}
            onChange={(dailyLimit) => patch({ dailyLimit })}
          />
          <NumberField
            title={t('每周次数上限', 'Weekly limit')}
            value={c.weeklyLimit}
            onChange={(weeklyLimit) => patch({ weeklyLimit })}
          />
        </div>
      </Block>
      <DeliveryPolicy config={c} patch={patch} />
      <Block title={t('自动重试和转化归因', 'Retries and conversion attribution')}>
        <div className="out-grid">
          <NumberField
            title={t('最大重试次数', 'Maximum retries')}
            value={c.maxRetries}
            onChange={(maxRetries) => patch({ maxRetries })}
          />
          <NumberField
            title={t('重试基础间隔（分钟）', 'Base retry interval (minutes)')}
            value={c.retryMinutes}
            min={1}
            onChange={(retryMinutes) => patch({ retryMinutes })}
          />
          <NumberField
            title={t('打开后的归因窗口（小时）', 'Post-open attribution (hours)')}
            value={c.attributionHours}
            onChange={(attributionHours) => patch({ attributionHours })}
          />
        </div>
      </Block>
    </div>
  );
}
