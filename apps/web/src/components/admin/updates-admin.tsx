'use client';

import { useEffect, useState } from 'react';
import {
  ArrowUpRight,
  Check,
  ChevronLeft,
  ChevronRight,
  Copy,
  GitBranch,
  LoaderCircle,
  Pause,
  Play,
  RefreshCw,
  ShieldCheck,
} from 'lucide-react';
import project from '../../../../../expo-project.json';
import type { Channel, Platform, Release, UpdatesPage } from '@/lib/server/updates';
import { useAdminLanguage } from './admin-language';
import {
  actionLabels,
  channelName,
  primary,
  readPage,
  secondary,
  UpdateConfirmation,
  type Dashboard,
  type Intent,
} from './update-actions';

const base = 'https://expo.dev/accounts/' + project.owner + '/projects/' + project.slug;
const channels = ['preview', 'production'] as const;
const platforms = ['ios', 'android'] as const;
const platformLabel = { ios: 'iOS', android: 'Android' };
const card = 'rounded-2xl border border-[#dfe6df] bg-white';
const muted = 'text-sm leading-relaxed text-[#617368]';

function PreviewGuide({ platform, open }: { platform: Platform; open: boolean }) {
  const t = useAdminLanguage();
  const [copied, setCopied] = useState(false);
  const command =
    'npm --prefix apps/mobile run update:preview -- --platform ' +
    platform +
    ' --message "' +
    t('填写更新说明', 'Your release note') +
    '"';
  return (
    <details open={open} className={card + ' px-5 py-4'}>
      <summary className="cursor-pointer text-sm font-semibold">
        {t('发布新的预览版本', 'Publish a new preview')}
      </summary>
      <div className="mt-4 space-y-3">
        <p className={muted}>
          {t(
            '在已登录 EAS 的开发机或 CI 中，从仓库根目录执行。刷新此页后，用预览包验证新版本。',
            'Run from the repository root on a workstation or CI signed into EAS. Refresh here and verify the release with a preview build.',
          )}
        </p>
        <div className="flex items-center justify-between gap-3 rounded-lg bg-[#172d24] px-4 py-3 text-green-50">
          <code className="break-all text-xs leading-relaxed" dir="ltr">
            {command}
          </code>
          <button
            className="shrink-0 rounded-md p-2 hover:bg-white/10"
            title={t('复制命令', 'Copy command')}
            aria-label={t('复制命令', 'Copy command')}
            onClick={async () => {
              try {
                await navigator.clipboard.writeText(command);
                setCopied(true);
              } catch (error) {
                console.error('updates.copy', error);
                setCopied(false);
              }
            }}
          >
            {copied ? <Check size={17} /> : <Copy size={17} />}
          </button>
        </div>
        <p className={muted}>
          {t(
            '脚本只发布 JS 与资源。首次接入、升级 SDK 或原生依赖变化时，需要重新构建并安装原生包。',
            'This publishes JS and assets. Initial setup, SDK upgrades and native changes require a new native build.',
          )}
        </p>
      </div>
    </details>
  );
}

function ReleaseInfo({ item, filter }: { item: Release; filter: (r: string) => void }) {
  const t = useAdminLanguage();
  const flags = {
    signed: t('签名更新', 'Signed'),
    rollout: t('灰度中', 'Rollout'),
    custom: t('自定义源', 'Custom host'),
  };
  return (
    <div className="min-w-0 space-y-1.5">
      <p className="break-words font-medium [overflow-wrap:anywhere]">
        {item.message ||
          (item.embedded
            ? t('回到内置版本', 'Embedded version')
            : t('未填写说明', 'No release note'))}
      </p>
      <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-[#62756a]">
        <time dateTime={item.createdAt}>
          {new Date(item.createdAt).toLocaleString(t('zh-CN', 'en-US'), {
            dateStyle: 'medium',
            timeStyle: 'short',
          })}
        </time>
        <a
          className="inline-flex items-center gap-1 font-mono hover:underline"
          title={item.group}
          href={base + '/updates/' + item.group}
          target="_blank"
          rel="noreferrer"
        >
          {item.group.slice(0, 8)}
          <ArrowUpRight size={12} />
        </a>
        {item.commit && (
          <span className="font-mono" title={item.commit}>
            Git {item.commit.slice(0, 7)}
          </span>
        )}
        {item.dirty && (
          <span className="text-amber-800">{t('含未提交改动', 'Uncommitted changes')}</span>
        )}
        {item.embedded && <span>{t('内置版本', 'Embedded')}</span>}
        {item.restriction && <span className="text-amber-800">{flags[item.restriction]}</span>}
      </div>
      <button
        onClick={() => filter(item.runtime)}
        className="max-w-full break-all text-start font-mono text-xs text-[#286748] hover:underline"
        title={t('按此原生指纹筛选', 'Filter by this runtime')}
      >
        Runtime {item.runtime}
      </button>
    </div>
  );
}

function ChannelCard({
  page,
  name,
  act,
  filter,
}: {
  page: Dashboard;
  name: Channel;
  act: (intent: Intent) => void;
  filter: (r: string) => void;
}) {
  const t = useAdminLanguage();
  const lane = page[name];
  const latest = lane?.latest;
  const labels = actionLabels(t);
  const toggle = lane?.paused ? 'resume' : 'pause';
  const writable = page.writableChannels.includes(name);
  const status = !lane
    ? t('未创建', 'Not created')
    : !lane.branchId
      ? t('自定义分流', 'Custom routing')
      : lane.paused
        ? t('已暂停', 'Paused')
        : t('分发中', 'Active');
  const active = lane?.branchId && !lane.paused;
  return (
    <section className={card + ' flex min-w-0 flex-col gap-4 p-5'}>
      <div className="flex flex-wrap items-center gap-2">
        <h2 className="text-lg font-semibold">{channelName(t, name)}</h2>
        {!writable && <span className="text-xs text-[#647a6c]">{t('只读', 'Read only')}</span>}
        <span
          className={
            'rounded-full px-2.5 py-1 text-xs font-medium ' +
            (active ? 'bg-[#e4f4e9] text-[#226142]' : 'bg-[#f6eddc] text-amber-800')
          }
        >
          {status}
        </span>
        {lane?.protected && (
          <span title={t('EAS 保护渠道', 'Protected by EAS')}>
            <ShieldCheck size={16} />
          </span>
        )}
        <a
          className="ml-auto inline-flex items-center gap-1 text-xs text-gray-500 hover:underline"
          href={base + '/channels' + (lane ? '/' + name : '')}
          target="_blank"
          rel="noreferrer"
        >
          <GitBranch size={13} />
          {name}
          <ArrowUpRight size={13} />
        </a>
      </div>
      <div className="grow">
        {latest ? (
          <>
            <p className="mb-1 text-xs text-[#647a6c]">{t('最近一次发布', 'Last published')}</p>
            <ReleaseInfo item={latest} filter={filter} />
          </>
        ) : (
          <p className={muted}>
            {!lane
              ? t(
                  '请先在 EAS 创建此渠道，并指向同名分支。',
                  'Create this channel in EAS and link it to the branch of the same name.',
                )
              : !lane.branchId
                ? t(
                    '此渠道没有单独指向同名分支。请在 EAS 管理分流。',
                    'This channel does not point exclusively to its matching branch. Manage routing in EAS.',
                  )
                : t('当前筛选下没有发布记录。', 'No releases match this selection.')}
          </p>
        )}
      </div>
      {writable && lane?.branchId && (
        <div className="flex flex-wrap items-center gap-3 border-t border-[#edf0ed] pt-3">
          {name === 'preview' && latest && active && !latest.restriction && !latest.embedded && (
            <button
              className={primary}
              onClick={() => act({ action: 'republish', channel: name, release: latest })}
            >
              {labels.republish}
            </button>
          )}
          <button className={secondary} onClick={() => act({ action: toggle, channel: name })}>
            {lane.paused ? <Play size={14} /> : <Pause size={14} />}
            {labels[toggle]}
          </button>
          {latest && active && !latest.restriction && !latest.embedded && (
            <button
              className="text-sm font-medium text-[#8a4531] hover:underline"
              onClick={() => act({ action: 'embedded', channel: name, release: latest })}
            >
              {labels.embedded}
            </button>
          )}
        </div>
      )}
    </section>
  );
}

function History({
  page,
  act,
  filter,
  move,
}: {
  page: Dashboard;
  act: (i: Intent) => void;
  filter: (r: string) => void;
  move: (offset: number) => void;
}) {
  const t = useAdminLanguage();
  const labels = actionLabels(t);
  const canPromote =
    page.writableChannels.includes('production') &&
    page.production?.branchId &&
    !page.production.paused;
  return (
    <section className={card + ' overflow-hidden'}>
      <header className="flex flex-wrap items-center justify-between gap-3 border-b border-[#e8ede9] px-5 py-4">
        <h2 className="font-semibold">{t('发布记录', 'Release history')}</h2>
        <div className="flex items-center gap-2">
          <button
            aria-label={t('上一页', 'Previous')}
            disabled={!page.offset}
            className={secondary}
            onClick={() => move(page.offset - page.pageSize)}
          >
            <ChevronLeft size={15} />
          </button>
          <span className="min-w-6 text-center text-sm">{1 + page.offset / page.pageSize}</span>
          <button
            aria-label={t('下一页', 'Next')}
            disabled={!page.production?.hasMore && !page.preview?.hasMore}
            className={secondary}
            onClick={() => move(page.offset + page.pageSize)}
          >
            <ChevronRight size={15} />
          </button>
        </div>
      </header>
      {channels.map((name) => {
        const lane = page[name];
        if (!lane?.history.length) return null;
        return (
          <section key={name}>
            <h3 className="bg-[#f1f5f1] px-5 py-2 text-xs font-semibold tracking-wide">
              {channelName(t, name)} · {platformLabel[page.platform]}
            </h3>
            <ul className="divide-y divide-[#edf0ed]">
              {lane.history.map((release) => {
                const available = !lane.paused && !release.embedded && !release.restriction;
                const promotion = name === 'preview' && canPromote && available;
                const restorable =
                  available &&
                  page.writableChannels.includes(name) &&
                  lane.latest?.group !== release.group &&
                  (page.offset > 0 ||
                    lane.history.some(
                      (x) =>
                        x.runtime === release.runtime &&
                        Date.parse(x.createdAt) > Date.parse(release.createdAt),
                    ));
                return (
                  <li
                    key={release.group}
                    className="flex flex-wrap items-center justify-between gap-4 px-5 py-4 text-sm"
                  >
                    <ReleaseInfo item={release} filter={filter} />
                    {(restorable || promotion) && (
                      <div className="flex flex-wrap items-center gap-2">
                        {restorable && (
                          <button
                            className={secondary}
                            onClick={() => act({ action: 'rollback', channel: name, release })}
                          >
                            {labels.rollback}
                          </button>
                        )}
                        {promotion &&
                          (release.environment === 'production' ? (
                            <button
                              className={primary}
                              onClick={() =>
                                act({ action: 'promote', channel: 'production', release })
                              }
                            >
                              {labels.promote}
                            </button>
                          ) : (
                            <span className="text-xs text-amber-800">
                              {t('环境与正式包不一致', 'Environment mismatch')}
                            </span>
                          ))}
                      </div>
                    )}
                  </li>
                );
              })}
            </ul>
          </section>
        );
      })}
      {!page.preview?.history.length && !page.production?.history.length && (
        <p className={muted + ' p-8 text-center'}>
          {t(
            '暂无记录。发布预览后，刷新即可查看。',
            'No matching releases. Refresh after publishing a preview.',
          )}
        </p>
      )}
    </section>
  );
}

export function UpdatesAdmin() {
  const t = useAdminLanguage();
  const [platform, choose] = useState<Platform>('ios');
  const [runtime, setRuntime] = useState('');
  const [offset, move] = useState(0);
  const [refresh, refreshPage] = useState(0);
  const [data, setData] = useState<UpdatesPage>();
  const [intent, act] = useState<Intent>();
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');

  useEffect(() => {
    const controller = new AbortController();
    setError('');
    setData(undefined);
    readPage(t, platform, runtime, offset, controller.signal)
      .then((page) => {
        if (!controller.signal.aborted) setData(page);
      })
      .catch((error) => {
        if (!controller.signal.aborted) setError(error.message);
      });
    return () => controller.abort();
  }, [platform, runtime, offset, refresh, t]);

  function filter(value: string) {
    setRuntime(value);
    move(0);
  }
  const loading = !data && !error;
  return (
    <main className="mx-auto max-w-7xl space-y-5 px-4 py-7 md:px-8 md:py-10">
      <div className="flex flex-wrap items-center justify-between gap-4">
        <div className="space-y-1.5">
          <h1 className="text-2xl font-semibold tracking-tight sm:text-3xl">
            {t('应用热更新', 'App updates')}
          </h1>
          <a
            href={base + '/updates'}
            target="_blank"
            rel="noreferrer"
            className="inline-flex items-center gap-1.5 text-sm text-[#48705b] hover:underline"
          >
            EAS Update · {project.slug}
            <ArrowUpRight size={14} />
          </a>
        </div>
        <div className="flex items-center gap-3">
          <div className="flex rounded-xl border border-[#dce5de] bg-[#edf1ed] p-1">
            {platforms.map((p) => (
              <button
                key={p}
                aria-pressed={platform === p}
                onClick={() => {
                  if (p !== platform) {
                    choose(p);
                    filter('');
                    setNotice('');
                  }
                }}
                className={
                  'rounded-lg px-4 py-2 text-sm font-medium ' +
                  (p === platform ? 'bg-white text-[#23593c] shadow-sm' : 'text-[#69746c]')
                }
              >
                {platformLabel[p]}
              </button>
            ))}
          </div>
          <button
            className={secondary}
            disabled={loading}
            onClick={() => {
              setNotice('');
              refreshPage((n) => n + 1);
            }}
          >
            <RefreshCw size={15} className={loading ? 'animate-spin' : ''} />
            {t('刷新', 'Refresh')}
          </button>
        </div>
      </div>
      {runtime && (
        <button className={secondary + ' max-w-full break-all'} onClick={() => filter('')}>
          <span>Runtime {runtime}</span> ×
        </button>
      )}
      {notice && (
        <p role="status" className="break-all rounded-xl bg-green-100 p-4 text-sm text-green-900">
          {notice}
        </p>
      )}
      {loading && (
        <p role="status" className={card + ' flex items-center justify-center gap-2 p-12 text-sm'}>
          <LoaderCircle size={18} className="animate-spin" />
          {t('正在读取 EAS…', 'Loading EAS…')}
        </p>
      )}
      {error && (
        <p role="alert" className="break-words rounded-xl bg-red-50 p-4 text-sm text-red-900">
          {error}
        </p>
      )}
      {data?.configured === false && (
        <div className={card + ' space-y-3 p-6'}>
          <h2 className="text-lg font-semibold">{t('连接 EAS Update', 'Connect EAS Update')}</h2>
          <p className={muted}>
            {t(
              '服务端尚未配置 EXPO_TOKEN。请在服务端密钥配置中添加可访问此项目的 Expo 机器人令牌，再重启 Web 服务。',
              'Add an Expo robot token for this project as EXPO_TOKEN in the Web server secrets, then restart the Web service.',
            )}
          </p>
          <a
            className={secondary}
            href="https://docs.expo.dev/accounts/programmatic-access/"
            target="_blank"
            rel="noreferrer"
          >
            {t('查看凭证配置', 'Token setup')}
            <ArrowUpRight size={14} />
          </a>
        </div>
      )}
      {data && (!data.configured || !data.writable) && (
        <p className={muted + ' break-words'}>
          {t(
            '发布、回退和暂停分发需要管理员发布权限。服务端 EXPO_UPDATE_PUBLISHERS 可填写当前用户 ID。',
            'Publishing, restoring and pausing require release access. Set EXPO_UPDATE_PUBLISHERS on the server with the administrator ID.',
          )}{' '}
          <code className="break-all">{data.userId}</code>
        </p>
      )}
      {data?.configured && (
        <>
          <div className="grid gap-5 md:grid-cols-2">
            {channels.map((name) => (
              <ChannelCard key={name} name={name} page={data} filter={filter} act={act} />
            ))}
          </div>
          <p className={muted}>
            {t(
              '点击原生指纹筛选兼容版本。更新在启动时后台下载，通常下次冷启动生效。',
              'Select a runtime fingerprint to filter compatible releases. Updates download on launch and usually apply at the next cold start.',
            )}
          </p>
          <History page={data} move={move} filter={filter} act={act} />
          {intent && (
            <UpdateConfirmation
              intent={intent}
              page={data}
              onClose={(message) => {
                act(undefined);
                if (message) setNotice(message);
                refreshPage((n) => n + 1);
              }}
            />
          )}
        </>
      )}
      <PreviewGuide
        key={platform}
        platform={platform}
        open={data?.configured === false || !!(data?.configured && !data.preview?.latest)}
      />
    </main>
  );
}
