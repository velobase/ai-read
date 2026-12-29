import { useState } from 'react';
import { Copy, Plus, Send, Trash2, Users } from 'lucide-react';
import type {
  AdminOutreachRequest,
  AdminOutreachSnapshot,
  Campaign,
  OutreachConfig,
} from '@/api-client/outreach';
import { useAdminLanguage } from '../admin-language';
import { CampaignEditor, newCampaign } from './campaign-editor';
import { label } from './fields';

export type Run = (input: AdminOutreachRequest) => Promise<AdminOutreachSnapshot | undefined>;

export function Campaigns({
  config,
  change,
  run,
  version,
  published,
}: {
  config: OutreachConfig;
  change: (campaigns: Campaign[]) => void;
  run: Run;
  version: number;
  published: boolean;
}) {
  const t = useAdminLanguage();
  const [selected, select] = useState('');
  const [kind, setKind] = useState('any');
  const [search, setSearch] = useState('');
  const [recipient, setRecipient] = useState('');
  const [estimate, setEstimate] = useState<{
    item: Campaign;
    count: number;
    reachable: AdminOutreachSnapshot['reachable'];
  }>();
  const list = config.campaigns
    .filter(
      (c) =>
        (kind === 'any' ||
          (kind === 'manual') === ['manual', 'scheduled', 'offer', 'update'].includes(c.trigger)) &&
        [c.name, c.id, c.trigger, label(c.trigger, t)]
          .join(' ')
          .toLowerCase()
          .includes(search.toLowerCase().trim()),
    )
    .sort((a, b) => a.priority.localeCompare(b.priority));
  const c = list.find((c) => c.id === selected) ?? list[0];
  const count = estimate?.item === c ? estimate?.count : undefined;
  const reach = estimate?.item === c ? estimate?.reachable : undefined;
  const byChannel =
    reach && c ? c.channels.map((ch) => label(ch, t) + ' · ' + reach[ch].toLocaleString()) : [];
  const title = (item: Campaign) => item.name || t('未命名活动', 'Untitled campaign');
  const add = (item: Campaign) => {
    change([...config.campaigns, item]);
    setSearch('');
    setKind('any');
    select(item.id);
  };
  const summary = c
    ? [title(c), c.channels.map((ch) => label(ch, t)).join(' → '), label(c.trigger, t)].join(' · ')
    : '';
  const canLaunch = config.enabled && published && c?.enabled && !!count;
  return (
    <div className="out-campaigns">
      <aside>
        <div className="admin-actions">
          <button className="admin-button flex-1" onClick={() => add(newCampaign(false))}>
            <Plus size={14} />
            {t('自动化', 'Automation')}
          </button>
          <button className="admin-button flex-1" onClick={() => add(newCampaign(true))}>
            <Plus size={14} />
            {t('群发', 'Broadcast')}
          </button>
        </div>
        <input
          className="admin-input"
          type="search"
          value={search}
          aria-label={t('筛选活动', 'Filter campaigns')}
          placeholder={t('名称、触发条件或 ID', 'Name, trigger or ID')}
          onChange={(e) => setSearch(e.target.value)}
        />
        <div className="admin-actions">
          {[
            ['any', t('全部', 'All')],
            ['auto', t('自动化', 'Automated')],
            ['manual', t('群发', 'Broadcasts')],
          ].map(([key, name]) => (
            <button
              className={'admin-button ' + (kind === key ? 'admin-primary' : 'admin-ghost')}
              key={key}
              onClick={() => setKind(key)}
            >
              {name}
            </button>
          ))}
        </div>
        <div className="out-list">
          {list.map((item) => (
            <button key={item.id} aria-pressed={item.id === c?.id} onClick={() => select(item.id)}>
              <span className="flex items-center justify-between gap-2">
                <strong>{title(item)}</strong>
                <span className="admin-badge" data-tone={item.enabled ? 'success' : ''}>
                  {item.enabled ? t('开启', 'On') : t('关闭', 'Off')}
                </span>
              </span>
              <span className="admin-subtle block mt-1">
                {item.priority.toUpperCase()} · {label(item.trigger, t)} ·{' '}
                {item.channels.map((ch) => label(ch, t)).join(' / ')}
              </span>
            </button>
          ))}
        </div>
      </aside>
      {c ? (
        <div className="min-w-0">
          <header className="admin-heading">
            <h2>{title(c)}</h2>
            <div className="admin-actions">
              <button
                className="admin-button"
                onClick={() =>
                  add({
                    ...c,
                    id: newCampaign(false).id,
                    enabled: false,
                    name: title(c) + t(' 副本', ' copy'),
                  })
                }
              >
                <Copy size={14} />
                {t('复制', 'Duplicate')}
              </button>
              <button
                className="admin-button admin-danger"
                onClick={() => {
                  if (
                    confirm(t('从草稿移除活动？', 'Remove campaign from draft?') + ' ' + title(c))
                  )
                    change(config.campaigns.filter((item) => item !== c));
                }}
              >
                <Trash2 size={14} />
                {t('删除', 'Remove')}
              </button>
            </div>
          </header>
          <div className="admin-inset mb-4 grid gap-3">
            <div className="admin-actions">
              <input
                className="admin-input flex-1 basis-48"
                value={recipient}
                aria-label={t('试发用户 ID', 'Test user ID')}
                placeholder={t('试发用户 ID，留空发给自己', 'Test user ID, blank for yourself')}
                onChange={(e) => setRecipient(e.target.value)}
              />
              <button
                className="admin-button"
                onClick={() => {
                  if (
                    confirm(
                      [
                        t('实际发送测试消息？', 'Send a real test message?'),
                        summary,
                        recipient.trim() || t('当前管理员', 'Current administrator'),
                      ].join('\n'),
                    )
                  )
                    void run({
                      op: 'test',
                      campaign: c,
                      version,
                      userId: recipient.trim() || undefined,
                    });
                }}
              >
                <Send size={14} />
                {t('试发', 'Test')}
              </button>
              <button
                className="admin-button"
                onClick={async () => {
                  setEstimate(undefined);
                  const result = await run({ op: 'estimate', campaign: c, version });
                  if (result?.estimate !== undefined)
                    setEstimate({ item: c, count: result.estimate, reachable: result.reachable });
                }}
              >
                <Users size={14} />
                {t('预估人数', 'Estimate')}
              </button>
            </div>
            {count !== undefined && (
              <div>
                <strong>
                  {t('匹配人数', 'Matching users')} · {count.toLocaleString()}
                </strong>
                {byChannel.length > 0 && (
                  <div className="admin-actions my-2">
                    <span>{t('分渠道可达人数', 'Reachable by channel')}</span>
                    {byChannel.map((line) => (
                      <span className="admin-badge" key={line}>
                        {line}
                      </span>
                    ))}
                  </div>
                )}
                <p className="admin-note">
                  {t(
                    '同一用户可能通过多个渠道触达。实际送达还取决于用户偏好、可用渠道、取消条件和频控。',
                    'Users can appear in multiple channels. Delivery depends on consent, channel availability, cancellation rules and frequency limits.',
                  )}
                </p>
              </div>
            )}
            {['manual', 'offer', 'update'].includes(c.trigger) && (
              <div className="admin-actions">
                <button
                  className="admin-button admin-primary"
                  disabled={!canLaunch}
                  onClick={async () => {
                    if (
                      !canLaunch ||
                      !confirm(
                        [
                          t('确认向以下人群正式发送？', 'Launch this broadcast?'),
                          summary,
                          'v' + version,
                          t('匹配人数', 'Matching users') + ' · ' + count,
                          ...byChannel,
                        ].join('\n'),
                      )
                    )
                      return;
                    const result = await run({ op: 'launch', version, campaignId: c.id });
                    if (result) setEstimate(undefined);
                  }}
                >
                  {t('确认群发', 'Launch broadcast')}
                </button>
                <span className="admin-note">
                  {t(
                    '启用、发布配置并预估人数后可群发。',
                    'Enable, publish and estimate before launch.',
                  )}
                </span>
              </div>
            )}
          </div>
          <CampaignEditor
            key={c.id}
            value={c}
            change={(value) => {
              if (value.trigger !== c.trigger || value.name !== c.name) {
                setKind('any');
                setSearch('');
              }
              select(c.id);
              change(config.campaigns.map((item) => (item === c ? value : item)));
            }}
          />
        </div>
      ) : (
        <div className="admin-empty">{t('未找到活动', 'No campaigns found')}</div>
      )}
    </div>
  );
}
