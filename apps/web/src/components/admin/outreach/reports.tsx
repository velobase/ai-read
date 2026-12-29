import { useState } from 'react';
import {
  channels,
  type AdminOutreachSnapshot,
  type AdminOutreachRequest,
  type Channel,
} from '@/api-client/outreach';
import { uiLocales } from '@/lib/i18n/config';
import { useAdminLanguage } from '../admin-language';
import { Block, DateTime, label, Text } from './fields';

type ReportFilters = Pick<AdminOutreachRequest, 'channel' | 'from' | 'to' | 'locale'>;
const metrics = [
  'queued',
  'sent',
  'delivered',
  'opened',
  'failed',
  'read',
  'story',
  'purchase',
  'subscription',
  'returned',
  'clicked',
  'unsubscribed',
  'bounced',
  'complained',
] as const;
type Metric = (typeof metrics)[number];
const rates = (a: number, b: number) => (b ? ((100 * a) / b).toFixed(1) + '%' : '—');

export function Reports({
  data,
  log,
  load,
}: {
  data: AdminOutreachSnapshot;
  log: boolean;
  load: (filters: ReportFilters) => void;
}) {
  const t = useAdminLanguage();
  const [filters, setFilters] = useState<ReportFilters>({});
  const [campaign, setCampaign] = useState('');
  const [search, setSearch] = useState('');
  const [status, setStatus] = useState('');
  const name = (id: string) => data.config.campaigns.find((c) => c.id === id)?.name || id;
  const matches = (id: string) => !campaign || campaign === id;
  const rows = data.stats.filter((s) => matches(s.campaignId));
  const totals = (metric: Metric) => rows.reduce((sum, row) => sum + Number(row[metric]), 0);
  const records = data.records.filter(
    (r) =>
      matches(r.campaignId) &&
      (!status || r.status === status) &&
      (r.userId.includes(search.trim()) || r.id.includes(search.trim())),
  );
  const title = (metric: Metric) =>
    metric === 'queued'
      ? t('入队', 'Enqueued')
      : metric === 'read'
        ? t('阅读', 'Reads')
        : label(metric, t);
  const date = (s: string | null) => (s ? new Date(s).toLocaleString(t('zh-CN', 'en')) : '—');
  return (
    <div className="grid min-w-0 gap-4">
      <div className="out-grid out-grid-small">
        <label className="admin-field">
          {t('渠道', 'Channel')}
          <select
            className="admin-input"
            value={filters.channel ?? ''}
            onChange={(e) =>
              setFilters({
                ...filters,
                channel: (e.target.value || undefined) as Channel | undefined,
              })
            }
          >
            <option value="">{t('全部', 'All')}</option>
            {channels.map((ch) => (
              <option key={ch} value={ch}>
                {label(ch, t)}
              </option>
            ))}
          </select>
        </label>
        <label className="admin-field">
          {t('语言', 'Language')}
          <select
            className="admin-input"
            value={filters.locale ?? ''}
            onChange={(e) => setFilters({ ...filters, locale: e.target.value || undefined })}
          >
            <option value="">{t('全部', 'All')}</option>
            {uiLocales.map(([code, name]) => (
              <option key={code} value={code}>
                {name}
              </option>
            ))}
          </select>
        </label>
        <DateTime
          title={t('开始时间', 'From')}
          value={filters.from ?? ''}
          onChange={(from) => setFilters({ ...filters, from: from || undefined })}
        />
        <DateTime
          title={t('结束时间', 'To')}
          value={filters.to ?? ''}
          onChange={(to) => setFilters({ ...filters, to: to || undefined })}
        />
        <button className="admin-button admin-primary self-end" onClick={() => load(filters)}>
          {t('查询', 'Apply filters')}
        </button>
      </div>
      <div className="out-grid">
        <label className="admin-field">
          {t('活动', 'Campaign')}
          <select
            className="admin-input"
            value={campaign}
            onChange={(e) => setCampaign(e.target.value)}
          >
            <option value="">{t('所有活动', 'All campaigns')}</option>
            {Array.from(new Set([...data.stats, ...data.records].map((r) => r.campaignId))).map(
              (id) => (
                <option key={id} value={id}>
                  {name(id)}
                </option>
              ),
            )}
          </select>
        </label>
        {log && (
          <>
            <Text
              title={t('用户或投递 ID', 'User or delivery ID')}
              value={search}
              onChange={setSearch}
            />
            <label className="admin-field">
              {t('状态', 'Status')}
              <select
                className="admin-input"
                value={status}
                onChange={(e) => setStatus(e.target.value)}
              >
                <option value="">{t('全部', 'All')}</option>
                {Array.from(new Set(data.records.map((r) => r.status))).map((key) => (
                  <option key={key} value={key}>
                    {label(key, t)}
                  </option>
                ))}
              </select>
            </label>
          </>
        )}
      </div>
      {log ? (
        <Block title={t('近期投递', 'Recent deliveries') + ' · ' + records.length}>
          <div className="out-scroll">
            <table>
              <thead>
                <tr>
                  {[
                    t('活动 / 分组', 'Campaign / variant'),
                    t('渠道', 'Channels'),
                    t('状态', 'Status'),
                    t('排队', 'Queued'),
                    t('发送', 'Sent'),
                    t('送达', 'Delivered'),
                    t('打开', 'Opened'),
                    t('用户 ID', 'User ID'),
                    t('投递 ID', 'Delivery ID'),
                  ].map((h) => (
                    <th key={h}>{h}</th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {records.map((r) => (
                  <tr key={r.id}>
                    <td>
                      {name(r.campaignId)} · {r.variant}{' '}
                      {r.isTest && <span className="admin-badge">{t('试发', 'Test')}</span>}
                    </td>
                    <td>
                      <details>
                        <summary className="cursor-pointer">
                          {r.channels.map((ch) => label(ch, t)).join(' / ')}
                        </summary>
                        {r.attempts.map((attempt, index) => (
                          <div className="py-1" key={index}>
                            <strong>{attempt.provider}</strong> · {label(attempt.status, t)} ×{' '}
                            {attempt.tries}
                            {attempt.error && <div>{attempt.error}</div>}
                            {attempt.receiptAt && (
                              <div>
                                {t('网关回执', 'Gateway receipt')} {date(attempt.receiptAt)}
                              </div>
                            )}
                            {attempt.deliveredAt && (
                              <div>
                                {t('送达', 'Delivered')} {date(attempt.deliveredAt)}
                              </div>
                            )}
                          </div>
                        ))}
                        {r.openedChannel && (
                          <div>
                            {t('打开渠道', 'First open')} · {label(r.openedChannel, t)}
                          </div>
                        )}
                      </details>
                    </td>
                    <td>
                      <span
                        className="admin-badge"
                        data-tone={r.status === 'failed' ? 'error' : r.openedAt ? 'success' : ''}
                      >
                        {label(r.status, t)}
                      </span>
                    </td>
                    {[r.createdAt, r.sentAt, r.deliveredAt, r.openedAt].map((s, i) => (
                      <td key={i}>{date(s)}</td>
                    ))}
                    <td>{r.userId}</td>
                    <td>{r.id}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          {!records.length && (
            <div className="admin-empty">{t('没有匹配的投递记录', 'No matching deliveries')}</div>
          )}
        </Block>
      ) : (
        <>
          <Block
            title={t('触达漏斗', 'Delivery funnel')}
            note={t(
              '回访率按送达数量计算，其余百分比按入队数量计算。推送服务接收和设备确认送达分别统计。',
              'The 24-hour return rate uses delivered messages. Other percentages use enqueued messages. Provider acceptance and delivery confirmations are counted separately.',
            )}
          >
            {(['queued', 'sent', 'delivered', 'opened'] as const).map((metric) => (
              <div className="out-bar" key={metric}>
                <span>{title(metric)}</span>
                <progress value={totals(metric)} max={Math.max(1, totals('queued'))} />
                <b>{totals(metric)}</b>
                <span>{rates(totals(metric), totals('queued'))}</span>
              </div>
            ))}
            <div
              className="out-bar"
              title={t(
                '送达后 24 小时内回访占送达数比例',
                'Return rate within 24 hours of delivery',
              )}
            >
              <span>{t('回访 / 送达', '24h returns / delivered')}</span>
              <progress value={totals('returned')} max={Math.max(1, totals('delivered'))} />
              <b>{totals('returned')}</b>
              <span>{rates(totals('returned'), totals('delivered'))}</span>
            </div>
            <div className="out-metrics">
              {metrics
                .slice(4)
                .filter((m) => m !== 'returned')
                .map((metric) => (
                  <div key={metric}>
                    <span className="admin-subtle">{title(metric)}</span>
                    <b>{totals(metric)}</b>
                  </div>
                ))}
            </div>
          </Block>
          <Block title={t('活动与分流效果', 'Campaign and variant performance')}>
            <div className="out-scroll">
              <table>
                <thead>
                  <tr>
                    <th>{t('活动 / 分组', 'Campaign / variant')}</th>
                    {metrics.map((m) => (
                      <th key={m}>{title(m)}</th>
                    ))}
                    <th>{t('打开 / 发送', 'Opens / sent')}</th>
                    <th>{t('24 小时回访 / 送达', '24h returns / delivered')}</th>
                  </tr>
                </thead>
                <tbody>
                  {rows.map((r) => (
                    <tr key={r.campaignId + ':' + r.variant}>
                      <td>
                        {name(r.campaignId)} · {r.variant}
                      </td>
                      {metrics.map((m) => (
                        <td key={m}>{r[m]}</td>
                      ))}
                      <td>{rates(r.opened, r.sent)}</td>
                      <td>{rates(r.returned, r.delivered)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            {!rows.length && (
              <div className="admin-empty">{t('暂无活动数据', 'No campaign data')}</div>
            )}
          </Block>
        </>
      )}
    </div>
  );
}
