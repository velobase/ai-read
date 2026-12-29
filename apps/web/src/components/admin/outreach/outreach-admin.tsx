'use client';

import { apiFetch } from '@/lib/api-fetch';
import { useCallback, useEffect, useRef, useState } from 'react';
import { Check, Download, History, RefreshCw, Upload, X } from 'lucide-react';
import type {
  AdminOutreachRequest,
  AdminOutreachSnapshot,
  OutreachConfig,
} from '@/api-client/outreach';
import { useAdminLanguage } from '../admin-language';
import { Block, Text } from './fields';
import { Campaigns, type Run } from './campaigns';
import { Policies, PrimerEditor } from './policies';
import { Reports } from './reports';

async function post(body: AdminOutreachRequest): Promise<AdminOutreachSnapshot> {
  const res = await apiFetch('/api/admin/outreach', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    cache: 'no-store',
    body: JSON.stringify(body),
  });
  if (!res.ok) {
    const message = await res.text();
    console.error('outreach.admin', body.op, res.status, message);
    if (res.headers.get('content-type')?.includes('application/json')) {
      const data = JSON.parse(message);
      if (typeof data?.error === 'string') {
        const issues = Array.isArray(data.issues) ? data.issues : [];
        throw new Error([data.error, ...issues, data.requestId].filter(Boolean).join(' · '));
      }
    }
    throw new Error(message);
  }
  return res.json();
}

function exportConfig(config: OutreachConfig, version: number) {
  const url = URL.createObjectURL(
    new Blob([JSON.stringify(config, null, 2)], { type: 'application/json' }),
  );
  const link = document.createElement('a');
  link.href = url;
  link.download = 'outreach-v' + version + '.json';
  link.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

export function OutreachAdmin() {
  const t = useAdminLanguage();
  const [snapshot, update] = useState<AdminOutreachSnapshot>();
  const [report, setReport] = useState<AdminOutreachSnapshot>();
  const [draft, edit] = useState<OutreachConfig>();
  const [raw, setRaw] = useState<string | null>(null);
  const [reason, setReason] = useState('');
  const [tab, setTab] = useState('campaigns');
  const [notice, setNotice] = useState<{ error?: boolean; text: string }>();
  const [busy, setBusy] = useState(false);
  const active = useRef(false);
  const dirty = !!draft || raw !== null;
  const config = draft ?? snapshot?.config;
  const version = snapshot?.version ?? 0;

  const run: Run = useCallback(
    async (input) => {
      if (active.current) return;
      active.current = true;
      setBusy(true);
      setNotice(undefined);
      try {
        const data = await post(input);
        if (input.op === 'publish' || input.op === 'rollback' || input.op === 'snapshot') {
          update(data);
          setReason('');
          edit(undefined);
          setRaw(null);
          setReport(undefined);
        }
        const messages = {
          publish: t('已发布配置', 'Configuration published'),
          rollback: t('已回滚', 'Rolled back'),
          validate: t('配置通过校验', 'Configuration validated'),
          test: t('试发已提交，请查看投递记录', 'Test queued. Check delivery records.'),
          launch: t('群发已提交，请查看投递记录', 'Broadcast queued. Check delivery records.'),
          estimate: '',
          snapshot: '',
        };
        if (messages[input.op]) setNotice({ text: data.message || messages[input.op] });
        return data;
      } catch (error) {
        console.error('outreach.admin.' + input.op, error);
        setNotice({ error: true, text: error instanceof Error ? error.message : String(error) });
      } finally {
        active.current = false;
        setBusy(false);
      }
    },
    [t],
  );
  useEffect(() => {
    if (!snapshot) void run({ op: 'snapshot' });
  }, [run, snapshot]);
  useEffect(() => {
    if (!dirty) return;
    const warn = (event: BeforeUnloadEvent) => {
      event.preventDefault();
      event.returnValue = true;
    };
    window.addEventListener('beforeunload', warn);
    return () => window.removeEventListener('beforeunload', warn);
  }, [dirty]);

  const change = (fields: Partial<OutreachConfig>) => {
    if (!config) return;
    edit({ ...config, ...fields });
    setNotice(undefined);
  };
  const discard = () => !dirty || confirm(t('放弃未发布的更改？', 'Discard unpublished changes?'));
  const switchTab = (next: string) => {
    if (tab === next) return;
    if (raw !== null) {
      setNotice({
        error: true,
        text: t(
          '请先校验并应用 JSON 或放弃修改。',
          'Validate and apply the JSON or discard changes first.',
        ),
      });
      return;
    }
    if (!['reports', 'log'].includes(next)) setReport(undefined);
    if (['log', 'reports'].includes(next) && !['log', 'reports'].includes(tab)) void loadReport({});
    setTab(next);
    setNotice(undefined);
  };
  const validate = async () => {
    try {
      const input = raw === null ? config : JSON.parse(raw);
      if (!input || typeof input !== 'object' || Array.isArray(input))
        throw new Error(t('需要 JSON 对象', 'Expected a JSON object'));
      const response = await run({ op: 'validate', config: input, version });
      if (response && raw !== null) {
        edit(input);
        setRaw(null);
      }
    } catch (error) {
      console.error('outreach.admin.parse', error);
      setNotice({ error: true, text: String(error) });
    }
  };
  const loadReport = async (filters: Omit<AdminOutreachRequest, 'op'>) => {
    if (active.current) return;
    active.current = true;
    setBusy(true);
    setNotice(undefined);
    try {
      setReport(await post({ op: 'snapshot', ...filters }));
    } catch (error) {
      console.error('outreach.admin.report', error);
      setNotice({ error: true, text: String(error) });
    } finally {
      active.current = false;
      setBusy(false);
    }
  };
  const tabs = [
    ['campaigns', t('活动', 'Campaigns')],
    ['primer', t('权限引导', 'Permission prompt')],
    ['policy', t('渠道与策略', 'Delivery policy')],
    ['reports', t('效果看板', 'Analytics')],
    ['log', t('投递记录', 'Deliveries')],
    ['json', 'JSON'],
    ['history', t('版本历史', 'History')],
  ];
  return (
    <div className="outreach" aria-busy={busy}>
      <div className="admin-heading">
        <div className="admin-actions">
          <h1>{t('运营触达', 'Outreach')}</h1>
          {snapshot && (
            <span className="admin-badge" data-tone="success">
              v{version}
            </span>
          )}
          {snapshot && !snapshot.config.enabled && (
            <span className="admin-badge" data-tone="warning">
              {t('已暂停', 'Paused')}
            </span>
          )}
          {dirty && (
            <span className="admin-badge" data-tone="warning">
              {t('未发布', 'Unpublished')}
            </span>
          )}
        </div>
        <div className="admin-actions">
          <button
            className="admin-button"
            disabled={busy}
            onClick={() => {
              if (discard()) void run({ op: 'snapshot' });
            }}
          >
            <RefreshCw className={busy ? 'animate-spin' : ''} size={14} />
            {t('刷新', 'Refresh')}
          </button>
          {config && (
            <button
              className="admin-button"
              disabled={busy || raw !== null}
              onClick={() => exportConfig(config, version)}
            >
              <Download size={14} />
              {t('导出草稿', 'Export draft')}
            </button>
          )}
        </div>
      </div>
      {notice && (
        <div className="admin-message out-notice" role={notice.error ? 'alert' : 'status'}>
          <span>{notice.text}</span>
          <button
            className="admin-button admin-icon admin-ghost"
            aria-label={t('关闭', 'Close')}
            onClick={() => setNotice(undefined)}
          >
            <X size={14} />
          </button>
        </div>
      )}
      {!snapshot && busy && (
        <div className="admin-empty">{t('正在读取配置…', 'Loading configuration…')}</div>
      )}
      {snapshot && config && (
        <fieldset disabled={busy} className="min-w-0">
          <div className="admin-tabs">
            {tabs.map(([key, name]) => (
              <button key={key} onClick={() => switchTab(key)} aria-pressed={tab === key}>
                {name}
                {key === 'campaigns' && <span>{config.campaigns.length}</span>}
              </button>
            ))}
          </div>
          {(dirty || tab === 'history') && (
            <div className="out-publish">
              <input
                className="admin-input min-w-0 flex-1 basis-60"
                aria-label={t('变更说明', 'Reason')}
                placeholder={t('发布或回滚前填写变更说明', 'Reason for publishing or rolling back')}
                value={reason}
                onChange={(e) => setReason(e.target.value)}
              />
              {dirty && (
                <>
                  <button className="admin-button" onClick={() => void validate()}>
                    <Check size={14} />
                    {raw === null
                      ? t('校验', 'Validate')
                      : t('校验并应用 JSON', 'Validate and apply JSON')}
                  </button>
                  <button
                    className="admin-button admin-primary"
                    disabled={raw !== null || !reason.trim()}
                    onClick={() => {
                      const scheduled = config.campaigns.filter(
                        (item) => item.enabled && item.trigger === 'scheduled',
                      );
                      if (
                        confirm(
                          [
                            t(
                              '发布整份配置？已启用的自动化及定时活动将生效。',
                              'Publish the full configuration? Enabled automations and schedules will go live.',
                            ),
                            reason,
                            ...scheduled.map(
                              (item) =>
                                item.name + ' · ' + new Date(item.scheduledAt).toLocaleString(),
                            ),
                          ].join('\n'),
                        )
                      )
                        void run({ op: 'publish', config, version, reason: reason.trim() });
                    }}
                  >
                    <Upload size={14} />
                    {t('发布配置', 'Publish')}
                  </button>
                </>
              )}
            </div>
          )}
          <div className="mt-5">
            {tab === 'campaigns' && (
              <Campaigns
                config={config}
                change={(campaigns) => change({ campaigns })}
                version={version}
                published={!dirty}
                run={run}
              />
            )}
            {tab === 'primer' && <PrimerEditor config={config} patch={change} />}
            {tab === 'policy' && (
              <Policies config={config} patch={change} readiness={snapshot.readiness} />
            )}
            {(tab === 'reports' || tab === 'log') && (
              <Reports
                data={report ?? snapshot}
                log={tab === 'log'}
                load={(filters) => void loadReport(filters)}
              />
            )}
            {tab === 'json' && (
              <Block
                title={t('完整配置', 'Full configuration')}
                note={t(
                  '粘贴草稿，校验后应用到编辑器。发布前仍可编辑。',
                  'Paste a draft and validate it to load it into the editor. Changes remain unpublished.',
                )}
              >
                <div className="admin-actions">
                  <button className="admin-button" onClick={() => void validate()}>
                    {t('校验并应用', 'Validate and apply')}
                  </button>
                  <button
                    className="admin-button"
                    disabled={raw === null}
                    onClick={() => {
                      setRaw(null);
                      setNotice(undefined);
                    }}
                  >
                    {t('放弃 JSON 修改', 'Discard JSON edits')}
                  </button>
                </div>
                <div className="font-mono">
                  <Text
                    title="JSON"
                    rows={26}
                    value={raw ?? JSON.stringify(config, null, 2)}
                    onChange={setRaw}
                  />
                </div>
              </Block>
            )}
            {tab === 'history' && (
              <Block
                title={t('版本历史', 'Version history')}
                note={t(
                  '回滚会生成新版本。请先填写回滚理由。',
                  'Rolling back creates a new version. Enter a reason above.',
                )}
              >
                {snapshot.history.map((it) => (
                  <div className="out-history" key={it.version}>
                    <strong>v{it.version}</strong>
                    <div className="flex-1">
                      <p>{it.reason}</p>
                      <div className="admin-subtle">
                        {it.actor} · {new Date(it.createdAt).toLocaleString()}
                      </div>
                    </div>
                    <button
                      className="admin-button"
                      disabled={version === it.version || !reason.trim()}
                      onClick={() => {
                        if (
                          discard() &&
                          confirm(
                            t('确认回滚至版本 ', 'Roll back to version ') +
                              'v' +
                              it.version +
                              '?\n' +
                              reason,
                          )
                        )
                          void run({
                            op: 'rollback',
                            version,
                            restoreVersion: it.version,
                            reason: reason.trim(),
                          });
                      }}
                    >
                      <History size={14} />
                      {t('回滚', 'Roll back')}
                    </button>
                  </div>
                ))}
                {!snapshot.history.length && (
                  <div className="admin-empty">{t('暂无发布记录', 'No published versions')}</div>
                )}
              </Block>
            )}
          </div>
        </fieldset>
      )}
    </div>
  );
}
