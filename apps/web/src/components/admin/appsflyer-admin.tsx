'use client';

import { useState, type FormEvent } from 'react';
import { Save } from 'lucide-react';
import { Switch } from 'radix-ui';
import { clientFields } from '@/api-client/request-metadata';
import { apiFetch } from '@/lib/api-fetch';
import { appsFlyerEvents, campaignKey } from '@/lib/appsflyer-events';
import type { readAppsFlyerSettings, appsFlyerStoryOptions } from '@/lib/server/appsflyer-settings';
import { useAdminLanguage } from './admin-language';

type Setting = Awaited<ReturnType<typeof readAppsFlyerSettings>>[number];
type Stories = Awaited<ReturnType<typeof appsFlyerStoryOptions>>;
type KeyName = 'devKey' | 's2sKey';
type Changes = Partial<Record<KeyName, string | null>>;

function PlatformSettings({ initial, stories }: { initial: Setting; stories: Stories }) {
  const t = useAdminLanguage();
  const [saved, setSaved] = useState(initial);
  const [enabled, setEnabled] = useState(initial.enabled);
  const [events, setEvents] = useState(initial.events);
  const [turns, setTurns] = useState(String(initial.activationTurns));
  const [attPromptTrigger, setAttPromptTrigger] = useState(initial.attPromptTrigger);
  const [debug, setDebug] = useState(initial.debugInstallations.join('\n'));
  const [links, setLinks] = useState(Object.entries(initial.deepLinkMap));
  const [keys, setKeys] = useState<Changes>({});
  const [status, setStatus] = useState<'idle' | 'saving' | 'saved' | 'conflict' | 'error'>('idle');
  const [error, setError] = useState('');
  const platform = saved.platform === 'ios' ? 'iOS' : 'Android';
  const locked = status === 'saving' || status === 'conflict';
  const campaigns = links.map(([campaign]) => campaign);
  const duplicate = new Set(campaigns).size !== campaigns.length;
  const invalidLinks =
    duplicate ||
    links.some(
      ([campaign, story]) =>
        !campaignKey.test(campaign) ||
        ((enabled || saved.deepLinkMap[campaign] !== story) &&
          !stories.some(({ id }) => id === story)),
    );
  const debugInstallations = debug.trim() ? debug.trim().split(/[,\s]+/) : [];
  const invalidDebug = debugInstallations.some((id) => !clientFields.installationId[2].test(id));
  const invalid =
    invalidLinks ||
    invalidDebug ||
    !Number.isInteger(Number(turns)) ||
    +turns < 1 ||
    +turns > 2147483647;
  const dirty =
    enabled !== saved.enabled ||
    attPromptTrigger !== saved.attPromptTrigger ||
    +turns !== saved.activationTurns ||
    debug !== saved.debugInstallations.join('\n') ||
    links.length !== Object.keys(saved.deepLinkMap).length ||
    links.some(([campaign, story]) => saved.deepLinkMap[campaign] !== story) ||
    keys.devKey !== undefined ||
    keys.s2sKey !== undefined ||
    events.length !== saved.events.length ||
    events.some((name) => !saved.events.includes(name));
  const missingKey =
    enabled && !(keys.devKey === undefined ? saved.hasDevKey : keys.devKey?.trim());
  const useApi3 = keys.s2sKey === undefined ? saved.hasS2sKey : !!keys.s2sKey?.trim();
  const fields = [
    {
      name: 'devKey',
      title: 'Dev Key',
      configured: saved.hasDevKey,
      note: t(
        '启用后下发给手机 SDK，也用于 API2 回传。请勿填入服务端密钥。',
        'Sent to the mobile SDK when enabled and used for API2. Never enter a server key here.',
      ),
    },
    {
      name: 's2sKey',
      title: t('S2S Key（可选）', 'S2S Key (optional)'),
      configured: saved.hasS2sKey,
      note: t(
        '仅服务器使用。配置后使用 API3，未配置或清除后使用 API2。',
        'Server only. Set this key for API3. Leave it unset or clear it to use API2.',
      ),
    },
  ] as const;

  function edit(name: KeyName, value: string | null | undefined) {
    setKeys({ ...keys, [name]: value });
    setStatus('idle');
  }

  async function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (locked || !dirty || missingKey || invalid) return;
    setStatus('saving');
    const failed = t('保存失败，请重试。', 'Could not save. Try again.');
    try {
      const response = await apiFetch('/api/admin/appsflyer', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          platform: saved.platform,
          version: saved.version,
          enabled,
          events,
          activationTurns: Number(turns),
          attPromptTrigger,
          debugInstallations,
          deepLinkMap: Object.fromEntries(links),
          ...keys,
        }),
      });
      if (response.status === 409) {
        setKeys({});
        setStatus('conflict');
        return;
      }
      if (!response.ok) {
        setError(
          response.status === 403
            ? t('需要管理员权限。', 'Administrator access required.')
            : response.status === 400
              ? t(
                  '请检查密钥、事件和故事的发布状态。',
                  'Check the keys, events and publication status of each story.',
                )
              : failed,
        );
        setStatus('error');
        return;
      }
      const next: Setting = await response.json();
      setSaved(next);
      setEnabled(next.enabled);
      setEvents(next.events);
      setDebug(next.debugInstallations.join('\n'));
      setLinks(Object.entries(next.deepLinkMap));
      setTurns(String(next.activationTurns));
      setAttPromptTrigger(next.attPromptTrigger);
      setKeys({});
      setStatus('saved');
    } catch (cause) {
      console.error('admin.appsflyer.save', cause);
      setError(failed);
      setStatus('error');
    }
  }

  return (
    <form
      className="admin-section grid gap-4"
      onSubmit={save}
      autoComplete="off"
      onChange={() => setStatus('idle')}
    >
      <div className="flex items-center justify-between gap-3">
        <div>
          <h2>{platform}</h2>
          <p className="admin-note">{saved.appId}</p>
        </div>
        <div className="admin-actions">
          <span className="admin-subtle">{enabled ? t('开启', 'On') : t('关闭', 'Off')}</span>
          <Switch.Root
            aria-label={platform + ' AppsFlyer'}
            className="h-6 w-11 rounded-full bg-[var(--subtle)] p-1 transition-colors data-[state=checked]:bg-[var(--strong)]"
            checked={enabled}
            disabled={locked}
            onCheckedChange={(next) => {
              setEnabled(next);
              setStatus('idle');
            }}
          >
            <Switch.Thumb className="block size-4 rounded-full bg-[var(--canvas)] transition-transform data-[state=checked]:translate-x-5" />
          </Switch.Root>
        </div>
      </div>
      {saved.platform === 'ios' && (
        <label className="admin-field">
          {t('iOS 跟踪授权（ATT）弹窗时机', 'iOS tracking permission (ATT) prompt')}
          <select
            className="admin-input max-w-sm"
            value={attPromptTrigger}
            disabled={locked}
            onChange={(event) =>
              setAttPromptTrigger(event.target.value as Setting['attPromptTrigger'])
            }
          >
            <option value="first_open">
              {t(
                '首次启动，Home 首屏显示 1.5 秒后',
                'First launch, 1.5 seconds after Home appears',
              )}
            </option>
            <option value="after_first_turn">
              {t('首次完成故事续写后', 'After the first story continuation')}
            </option>
          </select>
          <span className="admin-note">
            {t(
              '仅在用户尚未选择时请求系统授权。只有用户允许跟踪后才回传服务端事件，拒绝后仅使用 SKAdNetwork（SKAN）归因。',
              'Ask only if the user has not decided. Server events require ATT authorization. If denied, attribution uses SKAdNetwork (SKAN) only.',
            )}
          </span>
        </label>
      )}
      <div className="grid gap-4 sm:grid-cols-2">
        {fields.map(({ name, title, configured, note }) => {
          const clear = keys[name] === null;
          const id = saved.platform + '-' + name;
          return (
            <div key={name} className="admin-field">
              <label htmlFor={id}>{title}</label>
              <div className="flex items-center gap-2">
                <input
                  type="password"
                  id={id}
                  className="admin-input"
                  autoComplete="new-password"
                  autoCapitalize="none"
                  spellCheck={false}
                  disabled={locked || clear}
                  value={keys[name] ?? ''}
                  placeholder={
                    clear
                      ? t('保存后清除', 'Clear on save')
                      : configured
                        ? t('已配置，输入新值可替换', 'Configured. Type to replace.')
                        : t('未配置', 'Not configured')
                  }
                  onChange={(event) => edit(name, event.target.value || undefined)}
                />
                {configured && (
                  <button
                    type="button"
                    className="admin-button shrink-0"
                    disabled={locked}
                    aria-label={title + ' ' + (clear ? t('撤销', 'Undo') : t('清除', 'Clear'))}
                    onClick={() => edit(name, clear ? undefined : null)}
                  >
                    {clear ? t('撤销', 'Undo') : t('清除', 'Clear')}
                  </button>
                )}
              </div>
              <p className="admin-note">{note}</p>
            </div>
          );
        })}
      </div>
      <fieldset disabled={locked}>
        <legend className="text-sm font-medium">{t('服务端回传事件', 'Server events')}</legend>
        <div className="admin-actions mt-2">
          <span className="admin-badge" role="status">
            {dirty ? t('保存后', 'After saving') : t('当前', 'Current')} ·{' '}
            {useApi3 ? 'API3 + S2S Key' : 'API2 + Dev Key'}
            {(!enabled || !events.length) && t(' · 回传关闭', ' · Postbacks off')}
          </span>
          <button
            type="button"
            className="admin-button admin-ghost"
            onClick={() => {
              setEvents(events.length ? [] : appsFlyerEvents.map(({ name }) => name));
              setStatus('idle');
            }}
          >
            {events.length ? t('取消全选', 'Deselect all') : t('全选', 'Select all')}
          </button>
        </div>
        <p className="admin-note mb-2">
          {t(
            '回传失败时不会换接口重发。取消勾选所有事件可停止业务回传，保留 SDK 的安装和启动统计。',
            'Failed events stay on the selected API. Deselect all events to stop postbacks while keeping SDK install and launch reporting.',
          )}
        </p>
        <div className="grid gap-x-4 gap-y-2 sm:grid-cols-2 lg:grid-cols-3">
          {appsFlyerEvents.map(({ name, zh, en }) => (
            <label key={name} className="flex cursor-pointer items-start gap-2 py-1 text-sm">
              <input
                type="checkbox"
                className="mt-1"
                checked={events.includes(name)}
                onChange={(event) => {
                  const checked = event.target.checked;
                  setEvents((current) =>
                    checked ? [...current, name] : current.filter((value) => value !== name),
                  );
                }}
              />
              <span>
                {t(zh, en)}
                <span className="admin-subtle block break-all">{name}</span>
              </span>
            </label>
          ))}
        </div>
      </fieldset>
      <label className="admin-field max-w-sm">
        {t('激活所需的有效故事轮数', 'Completed story turns for activation')}
        <input
          type="number"
          min={1}
          max={2147483647}
          required
          step={1}
          value={turns}
          disabled={locked}
          className="admin-input"
          onChange={(event) => setTurns(event.target.value)}
        />
      </label>
      <fieldset disabled={locked} className="grid gap-2 min-w-0">
        <legend className="mb-1 text-sm font-medium">
          {t('OneLink 故事跳转', 'OneLink story destinations')}
        </legend>
        <p className="admin-note">
          {t(
            '活动参数须以字母或数字开头，只能用英文字母、数字、下划线和短横线，最多 128 位。仅可选择已发布的故事。',
            'Use 1–128 letters, digits, underscores or hyphens, starting with a letter or digit. Only published stories are available.',
          )}
        </p>
        {links.map(([campaign, story], index) => (
          <div key={index} className="flex items-center gap-2">
            <input
              type="text"
              required
              maxLength={128}
              className="admin-input"
              value={campaign}
              aria-label={t('活动参数', 'Campaign parameter') + ' ' + (index + 1)}
              placeholder={t('活动参数', 'Campaign parameter')}
              onChange={(event) =>
                setLinks(links.map((link, i) => (i === index ? [event.target.value, story] : link)))
              }
            />
            <select
              required
              className="admin-input"
              value={story}
              aria-label={t('目标故事', 'Destination story') + ' ' + (index + 1)}
              onChange={(event) =>
                setLinks(
                  links.map((link, i) => (i === index ? [campaign, event.target.value] : link)),
                )
              }
            >
              <option value="">{t('选择故事', 'Choose a story')}</option>
              {story && !stories.some(({ id }) => id === story) && (
                <option value={story} disabled>
                  {t('故事已下架', 'Story unavailable')}
                </option>
              )}
              {stories.map(({ id, zh, en }) => (
                <option key={id} value={id}>
                  {t(zh || en || id, en || zh || id)} · {id}
                </option>
              ))}
            </select>
            <button
              type="button"
              className="admin-button shrink-0"
              onClick={() => {
                setLinks(links.filter((_, i) => i !== index));
                setStatus('idle');
              }}
            >
              {t('移除', 'Remove')}
            </button>
          </div>
        ))}
        {invalidLinks && (
          <p role="alert" className="admin-warning">
            {duplicate
              ? t('活动参数不可重复。', 'Use distinct campaign parameters.')
              : t(
                  '请填入有效参数并选择已发布的故事。',
                  'Enter valid parameters and choose published stories.',
                )}
          </p>
        )}
        <button
          type="button"
          className="admin-button justify-self-start"
          disabled={!stories.length}
          onClick={() => {
            setLinks([...links, ['', '']]);
            setStatus('idle');
          }}
        >
          {t('添加跳转', 'Add destination')}
        </button>
      </fieldset>
      <label className="admin-field">
        {t('SDK 调试安装白名单', 'SDK debug allowlist')}
        <textarea
          className="admin-input"
          rows={2}
          value={debug}
          spellCheck={false}
          disabled={locked}
          placeholder={t(
            '每行一个安装 UUID，留空关闭调试。',
            'One installation UUID per line. Leave empty to disable debugging.',
          )}
          onChange={(event) => setDebug(event.target.value)}
        />
        {invalidDebug && (
          <span role="alert" className="admin-warning">
            {t('请检查安装 UUID 格式。', 'Check installation UUIDs.')}
          </span>
        )}
      </label>
      {dirty && saved.enabled && saved.events.length > 0 && (
        <p className="admin-note admin-warning" role="status">
          {t(
            '保存后，此平台旧配置下尚未发送的服务端事件将停止投递。',
            'Saving cancels pending server events queued under the previous settings for this platform.',
          )}
        </p>
      )}
      <div className="admin-actions">
        <button
          type="submit"
          className="admin-button admin-primary"
          disabled={locked || !dirty || missingKey || invalid}
        >
          <Save size={15} />
          {status === 'saving' ? t('保存中…', 'Saving…') : t('保存', 'Save') + ' ' + platform}
        </button>
        {missingKey && (
          <p role="alert" className="admin-warning">
            {t('启用前请先填写 Dev Key。', 'Enter a Dev Key before enabling.')}
          </p>
        )}
        {status === 'saved' && (
          <p role="status" className="admin-subtle">
            {t('已保存。', 'Saved.')}
          </p>
        )}
        {status === 'error' && (
          <p role="alert" className="admin-danger">
            {error}
          </p>
        )}
        {status === 'conflict' && (
          <div className="admin-actions" role="alert">
            {t('其他管理员已更新设置，请刷新。', 'Settings changed elsewhere. Refresh to edit.')}
            <button type="button" className="admin-button" onClick={() => window.location.reload()}>
              {t('刷新', 'Refresh')}
            </button>
          </div>
        )}
      </div>
    </form>
  );
}

export function AppsFlyerAdmin({ initial, stories }: { initial: Setting[]; stories: Stories }) {
  const t = useAdminLanguage();
  return (
    <div className="max-w-4xl">
      <header className="admin-heading">
        <h1>{t('AppsFlyer 广告归因', 'AppsFlyer attribution')}</h1>
      </header>
      <p className="admin-note">
        {t(
          '两端独立保存。密钥在服务器加密保存，后台不回显。关闭开关会保留密钥。',
          'Save each platform separately. Keys are encrypted on the server and cannot be viewed here. Turning a platform off keeps its keys.',
        )}
      </p>
      <p className="admin-note mt-1">
        {t(
          '应用启动或打开首页时读取配置。启用后 SDK 自动记录安装和启动，业务事件统一由服务端回传。',
          'The app checks settings at launch and when Home opens. When enabled, the SDK records installs and opens automatically. In-app events are sent by the server.',
        )}
      </p>
      {initial.map((setting) => (
        <PlatformSettings key={setting.platform} initial={setting} stories={stories} />
      ))}
    </div>
  );
}
