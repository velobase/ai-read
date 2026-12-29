import { useEffect, useRef, useState } from 'react';
import { Download, FileUp, RotateCcw } from 'lucide-react';
import { billingEnabled, type AdminConfig, type BillingConfig } from '@/api-client/billing';
import { useAdminLanguage, type Translate } from '../admin-language';
import { Check, ChannelStatus, Dialog, Field, Section, Select, platforms, time } from './controls';
import { ensureNumbers, errorText, readJSON, useAdminRequest, safeDraft } from './admin-api';

type Difference = { path: string; before: unknown; after: unknown };
const isRecord = (x: unknown): x is Record<string, unknown> =>
  !!x && typeof x === 'object' && !Array.isArray(x);
function identity(value: unknown) {
  if (!isRecord(value)) return null;
  const id =
    value.sku ??
    value.id ??
    value.action ??
    value.model ??
    (value.platform && value.productId ? value.platform + '/' + value.productId : null);
  return typeof id === 'string' && id ? id : null;
}
export function differences(a: BillingConfig, b: BillingConfig) {
  const result: Difference[] = [];
  function visit(path: string, before: unknown, after: unknown) {
    if (before === after) return;
    if (isRecord(before) && isRecord(after)) {
      for (const key of new Set([...Object.keys(before), ...Object.keys(after)])) {
        visit(path ? path + '.' + key : key, before[key], after[key]);
      }
      return;
    }
    if (Array.isArray(before) && Array.isArray(after)) {
      const left = before.map(identity),
        right = after.map(identity);
      if (
        !left.includes(null) &&
        !right.includes(null) &&
        new Set(left).size === left.length &&
        new Set(right).size === right.length
      ) {
        const old = new Map(left.map((id, i) => [id, before[i]]));
        const next = new Map(right.map((id, i) => [id, after[i]]));
        if (
          JSON.stringify(left.filter((id) => next.has(id))) !==
          JSON.stringify(right.filter((id) => old.has(id)))
        ) {
          result.push({ path: path + ' ↕', before: left, after: right });
        }
        for (const id of new Set([...left, ...right]))
          visit(path + '[' + id + ']', old.get(id), next.get(id));
        return;
      }
      if (JSON.stringify(before) === JSON.stringify(after)) return;
    }
    result.push({ path, before, after });
  }
  visit('', a, b);
  return result;
}
function diffValue(value: unknown, t: Translate) {
  if (value === undefined) return '—';
  if (typeof value === 'boolean') return value ? t('是', 'Yes') : t('否', 'No');
  if (typeof value === 'string') return value || '""';
  return JSON.stringify(value, null, 2);
}
export function Diff({
  from,
  to,
  source,
  target,
}: {
  from: BillingConfig;
  to: BillingConfig;
  source: string;
  target: string;
}) {
  const t = useAdminLanguage();
  const changes = differences(from, to);
  return changes.length ? (
    <div className="b-stack">
      <div className="admin-subtle">
        {changes.length} {t('处变更', 'changes')}
      </div>
      <div className="b-scroll b-diff">
        <table className="b-table">
          <thead>
            <tr>
              <th>{t('字段', 'Field')}</th>
              <th>{source}</th>
              <th>{target}</th>
            </tr>
          </thead>
          <tbody>
            {changes.map(({ path, before, after }, i) => (
              <tr key={i}>
                <th scope="row">{path}</th>
                <td className="admin-danger">
                  <pre>{diffValue(before, t)}</pre>
                </td>
                <td className="b-added">
                  <pre>{diffValue(after, t)}</pre>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </div>
  ) : (
    <p className="admin-note">{t('内容相同。', 'No differences.')}</p>
  );
}

function download(config: BillingConfig, name: string, t: Translate) {
  safeDraft(t, config);
  ensureNumbers(t, config);
  const url = URL.createObjectURL(
    new Blob([JSON.stringify(config, null, 2) + '\n'], { type: 'application/json' }),
  );
  const a = document.createElement('a');
  a.href = url;
  a.download = 'bypage-billing-' + name + '.json';
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}
export function Advanced({
  live,
  draft,
  raw,
  edit,
  apply,
  report,
  locked,
}: {
  live: AdminConfig;
  draft: BillingConfig;
  raw: string | null;
  edit: (raw: string | null) => void;
  apply: () => void;
  report: (message: string) => void;
  locked: boolean;
}) {
  const t = useAdminLanguage();
  const value = raw ?? JSON.stringify(draft, null, 2);
  const [loading, setLoading] = useState(false);
  const mounted = useRef(true);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);
  async function importFile(file: File) {
    setLoading(true);
    try {
      const imported = readJSON(t, (await file.text()).replace(/^\uFEFF/, ''));
      if (mounted.current) edit(JSON.stringify(imported, null, 2));
    } catch (e) {
      if (mounted.current) report(errorText(e, t));
    } finally {
      if (mounted.current) setLoading(false);
    }
  }
  return (
    <>
      <Section
        title={t('高级 JSON', 'Advanced JSON')}
        hint={t(
          '文件包含商品、定价和沙盒账号等内部配置，请妥善保管。先校验并应用到草稿，再审核发布。不要粘贴任何密钥。',
          'Keep exported prices and sandbox account data private. Validate and apply JSON to the draft, then review and publish. Never enter credentials.',
        )}
      >
        <div className="admin-actions">
          <label className="admin-button cursor-pointer">
            <FileUp size={14} />
            {t('导入文件', 'Import file')}
            <input
              className="sr-only"
              type="file"
              accept=".json,application/json"
              disabled={loading || locked}
              onChange={(e) => {
                const file = e.target.files?.[0];
                e.target.value = '';
                if (file) void importFile(file);
              }}
            />
          </label>
          <button
            className="admin-button"
            onClick={() => {
              try {
                download(draft, 'v' + live.version + '-draft', t);
              } catch (e) {
                report(errorText(e, t));
              }
            }}
            disabled={raw !== null}
          >
            <Download size={14} />
            {t('导出草稿', 'Export draft')}
          </button>
          <button
            className="admin-button"
            onClick={() => download(live.config, 'v' + live.version, t)}
          >
            <Download size={14} />
            {t('导出线上配置', 'Export live')}
          </button>
        </div>
        <textarea
          className="admin-input b-code"
          dir="ltr"
          rows={22}
          aria-label={t('配置 JSON', 'Configuration JSON')}
          value={value}
          spellCheck={false}
          autoComplete="off"
          disabled={loading}
          onChange={(e) => edit(e.target.value)}
        />
        <div className="admin-actions">
          <button
            className="admin-button admin-primary"
            disabled={loading || raw === null}
            onClick={apply}
          >
            {t('校验并应用到草稿', 'Validate and apply to draft')}
          </button>
          <button
            className="admin-button"
            disabled={loading || raw === null}
            onClick={() => edit(null)}
          >
            {t('撤销 JSON 编辑', 'Discard JSON edits')}
          </button>
        </div>
      </Section>
      <Section title={t('已应用到草稿的变更', 'Applied draft changes')}>
        <Diff
          from={live.config}
          to={draft}
          source={'v' + live.version}
          target={t('草稿', 'Draft')}
        />
      </Section>
    </>
  );
}

export function History({
  live,
  draft,
  rollback,
}: {
  live: AdminConfig;
  draft: BillingConfig;
  rollback: (version: number) => void;
}) {
  const t = useAdminLanguage();
  const [source, setSource] = useState(String(live.version));
  const [target, setTarget] = useState('draft');
  const versions = new Map(live.history.map((item) => [String(item.version), item.config]));
  versions.set(String(live.version), live.config);
  const choices = [...versions.keys()].map(
    (key) =>
      [key, 'v' + key + (key === String(live.version) ? t(' · 生效中', ' · Live') : '')] as const,
  );
  versions.set('draft', draft);
  return (
    <>
      <Section title={t('版本对比', 'Compare versions')}>
        <div className="b-pair">
          <Select label={t('原版本', 'From')} choices={choices} value={source} change={setSource} />
          <Select
            label={t('目标版本', 'To')}
            choices={[['draft', t('当前草稿', 'Working draft')], ...choices]}
            value={target}
            change={setTarget}
          />
        </div>
        <Diff
          from={versions.get(source) ?? live.config}
          to={versions.get(target) ?? draft}
          source={'v' + source}
          target={target === 'draft' ? t('草稿', 'Draft') : 'v' + target}
        />
      </Section>
      <Section
        title={t('发布与审计记录', 'Publication & audit history')}
        hint={t(
          '回滚会新建版本并重新校验商品与渠道映射。历史记录保留，现有用户账目不变。',
          'Rollback creates a validated version. It preserves publication history and user ledgers.',
        )}
      >
        {!live.history.length ? (
          <div className="admin-empty">{t('暂无发布记录', 'No publications yet')}</div>
        ) : (
          <div className="b-scroll">
            <table className="b-table">
              <thead>
                <tr>
                  <th>{t('版本', 'Version')}</th>
                  <th>{t('操作时间', 'Time')}</th>
                  <th>{t('操作人', 'Actor')}</th>
                  <th>{t('变更说明', 'Reason')}</th>
                  <th>{t('操作', 'Actions')}</th>
                </tr>
              </thead>
              <tbody>
                {live.history.map((row) => (
                  <tr key={row.version}>
                    <td>
                      v{row.version}{' '}
                      {row.version === live.version && (
                        <span className="admin-badge" data-tone="success">
                          {t('当前', 'Live')}
                        </span>
                      )}
                    </td>
                    <td>{time(row.at, t)}</td>
                    <td>{row.actor}</td>
                    <td>{row.reason}</td>
                    <td>
                      <div className="admin-actions">
                        <button
                          className="admin-button"
                          onClick={() => {
                            setSource(String(live.version));
                            setTarget(String(row.version));
                            document
                              .getElementById('billing-content')
                              ?.scrollIntoView({ block: 'start' });
                          }}
                        >
                          {t('对比', 'Compare')}
                        </button>
                        <button
                          className="admin-button"
                          onClick={() => download(row.config, 'v' + row.version, t)}
                        >
                          {t('导出', 'Export')}
                        </button>
                        {row.version !== live.version && (
                          <button
                            className="admin-button admin-danger"
                            onClick={() => rollback(row.version)}
                          >
                            <RotateCcw size={14} />
                            {t('回滚', 'Restore')}
                          </button>
                        )}
                      </div>
                    </td>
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
export type Proposal = { config: BillingConfig; target?: number };
export function Review({
  live,
  proposal,
  close,
  done,
  dirty,
}: {
  live: AdminConfig;
  proposal: Proposal;
  close: () => void;
  done: (response: AdminConfig) => void;
  dirty: boolean;
}) {
  const t = useAdminLanguage();
  const [reason, setReason] = useState('');
  const [busy, setBusy] = useState(false);
  const request = useAdminRequest();
  const [approved, setApproved] = useState(false);
  const [error, setError] = useState('');
  const { config, target } = proposal;
  const rollback = target !== undefined;
  async function commit() {
    if (!reason.trim() || busy || !approved) return;
    setBusy(true);
    setError('');
    try {
      const args = { version: live.version, reason: reason.trim() };
      const result = await request(
        t,
        rollback ? { op: 'rollback', target, ...args } : { op: 'publish', config, ...args },
      );
      done(result);
    } catch (e) {
      setError(errorText(e, t));
      setBusy(false);
    }
  }
  return (
    <Dialog
      title={
        rollback
          ? t('审核回滚', 'Review rollback') + ' · v' + target
          : t('审核并发布', 'Review & publish')
      }
      close={close}
      busy={busy}
    >
      <p className="admin-note">
        {t(
          '确认后，下列变更将按各自的平台设置生效。',
          'Once confirmed, changes take effect on the platforms selected below.',
        )}
      </p>
      <ChannelStatus config={config} payments={live.payments} review />
      {rollback && dirty && (
        <p className="admin-warning">
          {t('回滚成功将替换未发布的草稿。', 'Restoring also replaces the unpublished draft.')}
        </p>
      )}
      {platforms
        .filter(([key]) => billingEnabled(live.config, key) !== billingEnabled(config, key))
        .map(([key, name]) => (
          <p className="admin-warning" key={key}>
            {billingEnabled(config, key)
              ? t(`将启用 ${name} 计费。`, `${name} billing will be enabled.`)
              : t(`将关闭 ${name} 计费。`, `${name} billing will be disabled.`)}
          </p>
        ))}
      {platforms.map(([key, name]) => {
        if (key === 'web' || live.config.mobileAI[key].free === config.mobileAI[key].free)
          return null;
        return (
          <p className="admin-warning" key={key}>
            {config.mobileAI[key].free
              ? t(
                  `${name} 用户和游客将免费使用 GCP DeepSeek，每次按 0 积分记账。`,
                  `${name} users and guests will use GCP DeepSeek at 0 credits per request.`,
                )
              : t(
                  `${name} 将关闭免费 AI，恢复该平台的模型和计费规则。`,
                  `Free AI will end on ${name}. The platform's model and billing rules will apply.`,
                )}
          </p>
        );
      })}
      <Diff
        from={live.config}
        to={config}
        source={'v' + live.version}
        target={rollback ? 'v' + target : t('待发布', 'Proposed')}
      />
      <Field
        label={t('变更原因（必填，将写入审计记录）', 'Reason (required for audit)')}
        value={reason}
        change={setReason}
        multiline
        required
      />
      <Check
        label={t(
          '已核对渠道、计费规则与上述变更',
          'I reviewed channel settings, billing rules and changes',
        )}
        value={approved}
        change={setApproved}
      />
      {error && (
        <div className="admin-message whitespace-pre-wrap" role="alert">
          {error}
        </div>
      )}
      <div className="admin-actions justify-end">
        <button className="admin-button" onClick={close}>
          {t('取消', 'Cancel')}
        </button>
        <button
          className="admin-button admin-primary"
          onClick={commit}
          disabled={!reason.trim() || !approved || busy}
        >
          {rollback ? t('确认回滚', 'Restore version') : t('确认发布', 'Publish now')}
        </button>
      </div>
    </Dialog>
  );
}
