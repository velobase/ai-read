'use client';

import { useEffect, useRef, useState } from 'react';
import { CheckCheck, LoaderCircle, RefreshCw, RotateCcw, Send } from 'lucide-react';
import { billingEnabled, type AdminConfig, type BillingConfig } from '@/api-client/billing';
import { useAdminLanguage } from '../admin-language';
import {
  ensureNumbers,
  errorText,
  readJSON,
  AdminActor,
  useAdminRequest,
  safeDraft,
} from './admin-api';
import { platforms, providers } from './controls';
import { Catalog, Matrix } from './catalog';
import { Settings, Actions, Models } from './pricing';
import { Campaigns, Rewards, Walls } from './growth';
import { Accounts } from './accounts';
import { Advanced, History, Review, differences, type Proposal } from './review';

const tabs = [
  'settings',
  'products',
  'benefits',
  'actions',
  'models',
  'tasks',
  'campaigns',
  'walls',
  'accounts',
  'history',
  'json',
] as const;
type Tab = (typeof tabs)[number];

export function BillingAdmin({ actor }: { actor: string }) {
  return (
    <AdminActor.Provider value={actor}>
      <Workspace key={actor} />
    </AdminActor.Provider>
  );
}
function Workspace() {
  const request = useAdminRequest();
  const t = useAdminLanguage();
  const [live, setLive] = useState<AdminConfig>();
  const [draft, setDraft] = useState<BillingConfig>();
  const [tab, setTab] = useState<Tab>('settings');
  const [raw, setRaw] = useState<string | null>(null);
  const [busy, setBusy] = useState(true);
  const [proposal, setProposal] = useState<Proposal>();
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [revision, setRevision] = useState(0);
  const [reload, setReload] = useState(0);
  const messages = useRef<HTMLDivElement>(null);
  const count = live && draft ? differences(live.config, draft).length : 0;
  const dirty = count > 0 || raw !== null;
  const discard = t('将丢弃未发布的修改，继续吗？', 'Discard unpublished changes?');
  const titles: Record<Tab, string> = {
    settings: t('基础设置', 'Settings'),
    products: t('商品与档位', 'Products'),
    benefits: t('权益矩阵', 'Entitlements'),
    actions: t('计费项目', 'Actions'),
    models: t('模型价格', 'Model rates'),
    tasks: t('奖励任务', 'Rewards'),
    campaigns: t('促销活动', 'Campaigns'),
    walls: t('付费墙与实验', 'Paywalls'),
    accounts: t('用户账务', 'Accounts'),
    history: t('版本与审计', 'History'),
    json: t('高级 JSON', 'JSON'),
  };
  const counts: Partial<Record<Tab, number>> = {
    products: draft?.products.length,
    actions: draft?.actions.length,
    models: draft?.models.length,
    tasks: draft?.tasks.length,
    campaigns: draft?.campaigns.length,
    walls: draft?.walls.length,
  };
  function replace(data: AdminConfig) {
    setLive(data);
    setDraft(data.config);
    setRaw(null);
    setProposal(undefined);
    setRevision((v) => v + 1);
  }
  function report(message: string) {
    setError(message);
    setNotice('');
    requestAnimationFrame(() => messages.current?.scrollIntoView({ block: 'nearest' }));
  }
  // Locale switches should translate the current draft without refetching or replacing it.
  const translate = useRef(t);
  useEffect(() => {
    translate.current = t;
  }, [t]);
  useEffect(() => {
    const controller = new AbortController();
    setBusy(true);
    setError('');
    setNotice('');
    request(translate.current, undefined, controller.signal)
      .then((data) => {
        if (!controller.signal.aborted) replace(data);
      })
      .catch((e) => {
        if (!controller.signal.aborted) report(errorText(e, translate.current));
      })
      .finally(() => {
        if (!controller.signal.aborted) setBusy(false);
      });
    return () => controller.abort();
  }, [reload]);
  useEffect(() => {
    if (!dirty) return;
    function warn(event: BeforeUnloadEvent) {
      event.preventDefault();
      event.returnValue = true;
    }
    function leave(event: MouseEvent) {
      if (
        event.defaultPrevented ||
        event.metaKey ||
        event.ctrlKey ||
        event.shiftKey ||
        event.altKey ||
        event.button !== 0
      )
        return;
      const anchor = event.target instanceof Element ? event.target.closest('a') : null;
      if (
        anchor &&
        !anchor.target &&
        !anchor.download &&
        anchor.pathname !== location.pathname &&
        !window.confirm(discard)
      ) {
        event.preventDefault();
        event.stopPropagation();
      }
    }
    window.addEventListener('beforeunload', warn);
    document.addEventListener('click', leave, true);
    return () => {
      window.removeEventListener('beforeunload', warn);
      document.removeEventListener('click', leave, true);
    };
  }, [dirty, discard]);
  function clear() {
    setError('');
    setNotice('');
  }
  function change(next: BillingConfig) {
    try {
      safeDraft(t, next);
      setDraft(next);
      clear();
    } catch (e) {
      report(errorText(e, t));
    }
  }
  function edit(value: string | null) {
    try {
      if (value !== null) {
        safeDraft(t, value);
        let parsed: unknown;
        try {
          parsed = JSON.parse(value);
        } catch (error) {
          if (!(error instanceof SyntaxError)) throw error;
        }
        if (parsed) safeDraft(t, parsed);
      }
      setRaw(value === JSON.stringify(draft, null, 2) ? null : value);
      clear();
    } catch (e) {
      report(errorText(e, t));
    }
  }
  async function validate(mode: 'validate' | 'publish' | 'apply' | 'rollback', target?: number) {
    if (!live || !draft || busy) return;
    setBusy(true);
    clear();
    try {
      const candidate =
        mode === 'apply'
          ? readJSON(t, raw ?? '')
          : mode === 'rollback'
            ? live.history.find((v) => v.version === target)?.config
            : draft;
      if (mode !== 'apply' && mode !== 'rollback') ensureNumbers(t, draft);
      const result = await request(t, {
        op: 'validate',
        target,
        config: candidate,
        version: live.version,
        reason: '',
      });
      if (result.version !== live.version)
        throw new Error(
          t(
            '线上版本变化，请导出草稿并刷新。',
            'Live version changed. Export your draft and refresh.',
          ),
        );
      if (mode === 'apply') {
        setDraft(result.config);
        setRaw(null);
        setRevision((v) => v + 1);
        setNotice(
          t(
            'JSON 已通过校验并应用到草稿，尚未发布。',
            'JSON validated and applied to the draft. Not published yet.',
          ),
        );
      } else if (mode === 'validate') {
        setNotice(t('服务端校验通过。', 'Server validation passed.'));
      } else if (!differences(live.config, result.config).length) {
        setNotice(t('配置与线上相同，无需发布。', 'Identical to the live configuration.'));
      } else setProposal({ config: result.config, target });
    } catch (e) {
      report(errorText(e, t));
    } finally {
      setBusy(false);
    }
  }
  const editor = draft ? { value: draft, change } : undefined;
  function content() {
    if (!editor || !live || !draft) return null;
    switch (tab) {
      case 'settings':
        return <Settings {...editor} payments={live.payments} vertexProject={live.vertexProject} />;
      case 'products':
        return <Catalog {...editor} live={live.config} />;
      case 'benefits':
        return <Matrix {...editor} />;
      case 'actions':
        return <Actions {...editor} />;
      case 'models':
        return <Models {...editor} />;
      case 'tasks':
        return <Rewards {...editor} />;
      case 'campaigns':
        return <Campaigns {...editor} />;
      case 'walls':
        return <Walls {...editor} results={live.experiments} />;
      case 'accounts':
        return <Accounts config={live.config} />;
      case 'history':
        return (
          <History
            live={live}
            draft={draft}
            rollback={(version) => validate('rollback', version)}
          />
        );
      case 'json':
        return (
          <Advanced
            live={live}
            draft={draft}
            raw={raw}
            edit={edit}
            report={report}
            locked={busy}
            apply={() => validate('apply')}
          />
        );
    }
  }
  return (
    <div className="b-admin" aria-busy={busy}>
      <div className="admin-heading">
        <div>
          <div className="admin-actions">
            <h1>{t('商品与计费', 'Products & billing')}</h1>
            {live && (
              <>
                <span className="admin-subtle">
                  {t('线上', 'Live')} v{live.version}
                </span>
                {platforms.map(([key, name]) => {
                  const active = billingEnabled(live.config, key);
                  return (
                    <span
                      className="admin-badge"
                      key={key}
                      data-tone={active ? 'success' : 'muted'}
                    >
                      {name} · {active ? t('已启用', 'Active') : t('已停用', 'Off')}
                    </span>
                  );
                })}
              </>
            )}
          </div>
          {live && (
            <div className="admin-actions mt-2">
              <span className="admin-subtle">{t('支付凭据', 'Payment credentials')}</span>
              {platforms.map(([key]) => (
                <span
                  className="admin-badge"
                  key={key}
                  data-tone={live.payments[key] ? 'success' : 'warning'}
                >
                  {providers[key]} ·{' '}
                  {live.payments[key] ? t('已配置', 'Configured') : t('未配置', 'Missing')}
                </span>
              ))}
            </div>
          )}
        </div>
        <div className="admin-actions">
          {dirty && (
            <span className="admin-badge" data-tone="warning">
              {raw !== null
                ? t('JSON 待应用', 'JSON pending')
                : count + ' ' + t('处未发布变更', 'draft changes')}
            </span>
          )}
          {dirty && live && (
            <button
              className="admin-button"
              disabled={busy}
              onClick={() => {
                if (window.confirm(discard)) {
                  replace(live);
                  clear();
                }
              }}
            >
              <RotateCcw size={14} />
              {t('重置', 'Reset')}
            </button>
          )}
          <button
            className="admin-button"
            disabled={busy}
            onClick={() => {
              if (!dirty || window.confirm(discard)) setReload((v) => v + 1);
            }}
          >
            {busy ? <LoaderCircle size={14} className="animate-spin" /> : <RefreshCw size={14} />}
            {t('刷新', 'Refresh')}
          </button>
          {live && (
            <>
              <button
                className="admin-button"
                disabled={busy || raw !== null}
                onClick={() => validate('validate')}
              >
                <CheckCheck size={14} />
                {t('校验', 'Validate')}
              </button>
              <button
                className="admin-button admin-primary"
                disabled={busy || !count || raw !== null}
                onClick={() => validate('publish')}
              >
                <Send size={14} />
                {t('审核并发布', 'Review & publish')}
              </button>
            </>
          )}
        </div>
      </div>
      {live && (
        <nav className="admin-tabs b-tabs" aria-label={t('计费模块', 'Billing sections')}>
          {tabs.map((id) => (
            <button
              key={id}
              aria-pressed={id === tab}
              disabled={busy}
              onClick={() => {
                if (tab === id) return;
                if (
                  raw !== null &&
                  !window.confirm(
                    t(
                      'JSON 尚未应用到草稿，丢弃 JSON 编辑并离开吗？',
                      'Discard unapplied JSON edits and leave?',
                    ),
                  )
                )
                  return;
                setRaw(null);
                setTab(id);
                clear();
              }}
            >
              {titles[id]}
              {counts[id] !== undefined && <span>{counts[id]}</span>}
            </button>
          ))}
        </nav>
      )}
      <div ref={messages} className="b-messages">
        {error && (
          <div role="alert" className="admin-message">
            {error}
          </div>
        )}
        {notice && (
          <div role="status" className="admin-message">
            {notice}
          </div>
        )}
      </div>
      <fieldset key={revision} disabled={busy} id="billing-content">
        {content()}
      </fieldset>
      {live && proposal && (
        <Review
          live={live}
          proposal={proposal}
          dirty={dirty}
          close={() => setProposal(undefined)}
          done={(data) => {
            replace(data);
            setNotice(t('已发布版本', 'Published version') + ' v' + data.version);
          }}
        />
      )}
    </div>
  );
}
