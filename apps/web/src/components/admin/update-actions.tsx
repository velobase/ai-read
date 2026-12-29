'use client';

import { apiFetch } from '@/lib/api-fetch';
import { useEffect, useRef, useState } from 'react';
import { ArrowRight, LoaderCircle, X } from 'lucide-react';
import type { Channel, Platform, Release, UpdateCommand, UpdatesPage } from '@/lib/server/updates';
import { useAdminLanguage } from './admin-language';

export type Dashboard = Extract<UpdatesPage, { configured: true }>;
type T = ReturnType<typeof useAdminLanguage>;
export type Intent =
  | { action: 'pause' | 'resume'; channel: Channel }
  | { action: 'promote'; channel: 'production'; release: Release }
  | { action: 'republish'; channel: 'preview'; release: Release }
  | { action: 'rollback' | 'embedded'; channel: Channel; release: Release };

export const primary =
  'inline-flex items-center justify-center gap-2 rounded-lg bg-[#246247] px-4 py-2.5 text-sm font-medium text-white hover:bg-[#194b35] disabled:opacity-40';
export const secondary =
  'inline-flex items-center justify-center gap-2 rounded-lg border border-[#d9e2db] bg-white px-3 py-2 text-sm font-medium text-[#234a36] hover:bg-[#f2f6f2] disabled:opacity-40';

export function actionLabels(t: T) {
  return {
    pause: t('暂停分发', 'Pause updates'),
    resume: t('恢复分发', 'Resume updates'),
    promote: t('发布到正式渠道', 'Publish to production'),
    republish: t('重新发布预览', 'Republish preview'),
    rollback: t('回退到此版本', 'Restore this update'),
    embedded: t('回到内置版本', 'Restore embedded version'),
  };
}

export function channelName(t: T, name: Channel) {
  return name === 'preview' ? t('预览', 'Preview') : t('正式', 'Production');
}

async function adminRequest<Body>(t: T, query: string, options: RequestInit) {
  const response = await apiFetch('/api/admin/updates' + query, { ...options, cache: 'no-store' });
  if (response.ok) return (await response.json()) as Body;
  const messages: Record<string, string> = {
    forbidden: t('需要管理员权限。', 'Administrator access is required.'),
    readonly: t('当前账号或渠道没有发布权限。', 'Release access is required for this channel.'),
    conflict: t(
      '版本或渠道已变化，或当前状态不支持操作。请刷新后检查。',
      'This release or channel has changed or is not writable. Refresh before continuing.',
    ),
    invalid: t('请检查提交的内容。', 'Check your request.'),
    unconfirmed: t(
      '无法确认操作结果。请刷新并查看 EAS 历史，勿重复提交。',
      'Result unknown. Refresh and check EAS history before trying again.',
    ),
    unconfigured: t('服务端尚未配置 Expo 凭证。', 'The Expo token has not been configured.'),
  };
  const body = await response.json();
  const id = response.headers.get('x-request-id');
  throw new Error(
    (messages[body.error] ??
      t(
        '无法读取 EAS，请检查服务端凭证与访问权限。',
        'Cannot reach EAS. Check the server token and permissions.',
      )) + (id ? ' · ' + id : ''),
  );
}

export function readPage(
  t: T,
  platform: Platform,
  runtime: string,
  offset: number,
  signal: AbortSignal,
) {
  const query = new URLSearchParams({ platform, offset: String(offset) });
  if (runtime) query.set('runtime', runtime);
  return adminRequest<UpdatesPage>(t, '?' + query, { signal });
}

export function UpdateConfirmation({
  intent,
  page,
  onClose,
}: {
  intent: Intent;
  page: Dashboard;
  onClose: (notice?: string) => void;
}) {
  const t = useAdminLanguage();
  const dialog = useRef<HTMLDialogElement>(null);
  const [current, setCurrent] = useState<Dashboard>();
  const [message, setMessage] = useState('');
  const [error, setError] = useState('');
  const [saving, setSaving] = useState(false);
  const title = actionLabels(t)[intent.action];
  const platform = page.platform;
  const release = 'release' in intent ? intent.release : null;
  const name = intent.channel;
  const target = current?.[name];
  const head = target?.latest;
  const conflict = t(
    '目标已变化、正在灰度或使用受限配置。请刷新并在 EAS 查看。',
    'The target changed or has a restricted configuration. Refresh and check EAS.',
  );
  const blocked =
    !!current &&
    (!current.writableChannels.includes(name) ||
      !target?.branchId ||
      target.id !== page[name]?.id ||
      target.branchId !== page[name]?.branchId ||
      target.paused !== page[name]?.paused ||
      (release &&
        (target.paused ||
          head?.restriction ||
          ((intent.action === 'embedded' || intent.action === 'republish') &&
            head?.group !== release.group) ||
          (intent.action === 'rollback' && (!head || head.group === release.group)) ||
          (intent.action === 'promote' &&
            (current.preview?.paused ||
              !current.preview?.branchId ||
              current.preview.branchId !== page.preview?.branchId)))));
  useEffect(() => {
    const controller = new AbortController();
    const modal = dialog.current!;
    modal.showModal();
    // Read the matching platform and runtime before confirming, even when browsing all builds.
    readPage(t, platform, release?.runtime ?? '', 0, controller.signal)
      .then((data) => {
        if (controller.signal.aborted) return;
        if (data.configured) setCurrent(data);
        else setError(t('请配置 Expo 凭证。', 'Configure Expo credentials first.'));
      })
      .catch((e) => {
        if (!controller.signal.aborted) setError(e.message);
      });
    return () => {
      controller.abort();
      modal.close();
    };
  }, [platform, release, t]);

  async function submit() {
    if (!target?.branchId || saving || blocked || error) return;
    const payload: UpdateCommand = !('release' in intent)
      ? { ...intent, channelId: target.id, branchId: target.branchId }
      : {
          action: intent.action,
          channel: name,
          platform,
          group: intent.release.group,
          runtime: intent.release.runtime,
          expectedHead: head?.group ?? null,
          branchId: target.branchId,
          message: message.trim(),
        };
    setSaving(true);
    try {
      const result = await adminRequest<{ group: string | null }>(t, '', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
      });
      onClose(t('EAS 已确认操作', 'Confirmed by EAS') + (result.group ? ' · ' + result.group : ''));
    } catch (cause) {
      setError(
        cause instanceof Error && cause.message.includes(' · ')
          ? cause.message
          : t(
              '结果未确认，请检查 EAS 历史后再操作。',
              'Result unknown. Check EAS before retrying.',
            ),
      );
      setSaving(false);
    }
  }

  return (
    <dialog
      ref={dialog}
      aria-labelledby="update-title"
      onCancel={(event) => {
        event.preventDefault();
        if (!saving) onClose();
      }}
      className="fixed inset-0 m-auto w-[calc(100%-2rem)] max-w-lg overflow-y-auto rounded-2xl bg-white p-0 text-[#223d30] shadow-xl backdrop:bg-[#102b20]/40"
    >
      <form
        className="space-y-5 p-6"
        onSubmit={(e) => {
          e.preventDefault();
          void submit();
        }}
      >
        <div className="flex items-center justify-between gap-3">
          <h2 id="update-title" className="text-xl font-semibold">
            {title}
          </h2>
          <button
            type="button"
            disabled={saving}
            className="p-1"
            aria-label={t('关闭', 'Close')}
            onClick={() => onClose()}
          >
            <X size={19} />
          </button>
        </div>
        {release ? (
          <>
            <div className="space-y-2 rounded-xl bg-[#f2f6f2] p-4 text-sm">
              <div className="font-semibold">
                {channelName(t, name)} · {platform === 'ios' ? 'iOS' : 'Android'}
              </div>
              <div className="break-all font-mono text-xs">Runtime {release.runtime}</div>
              <div className="flex items-center gap-2 font-mono">
                {head?.group.slice(0, 8) ?? '—'} <ArrowRight size={14} />
                {intent.action === 'embedded'
                  ? t('内置版本', 'Embedded')
                  : intent.action === 'republish'
                    ? t('新预览记录', 'New preview group')
                    : release.group.slice(0, 8)}
              </div>
              <p className="break-words">{release.message}</p>
            </div>
            <p className="text-sm leading-relaxed">
              {intent.action === 'embedded'
                ? t(
                    '匹配的设备将在下次应用更新时回到安装包自带的版本。',
                    'Matching devices will return to the version bundled with the app.',
                  )
                : name === 'preview'
                  ? t(
                      '将使用这份更新创建一条新的预览记录。只有平台和原生指纹匹配的预览包会收到。',
                      'A new preview group will use this bundle. Only matching preview builds will receive it.',
                    )
                  : t(
                      '将重新发布这份已构建的更新。只有匹配上方平台和原生指纹的正式包会收到。',
                      'This republishes the existing bundle. Only production builds matching this platform and runtime can receive it.',
                    )}
            </p>
            <label className="block text-sm font-medium">
              {t('发布说明', 'Release note')}
              <textarea
                className="mt-2 block w-full rounded-lg border border-[#d7e2d8] p-3 font-normal"
                required
                rows={3}
                maxLength={500}
                value={message}
                disabled={saving}
                onChange={(e) => setMessage(e.target.value)}
                placeholder={t(
                  '记录这次操作的原因，将保存在 EAS。',
                  'Explain this change for the EAS release history.',
                )}
              />
            </label>
          </>
        ) : (
          <div className="rounded-xl bg-amber-50 p-4 text-sm leading-relaxed text-amber-950">
            <strong>
              {channelName(t, name)} · {t('全部平台和原生版本', 'All platforms and runtimes')}
            </strong>
            <p className="mt-2">
              {intent.action === 'pause'
                ? t(
                    '暂停后，设备不再下载这个渠道的新更新。已下载的内容仍可能生效。',
                    'Devices will stop downloading updates on this channel. Already downloaded updates may still apply.',
                  )
                : t(
                    '恢复后，全部设备可以继续接收此渠道中匹配的更新。',
                    'All compatible devices will be eligible for updates on this channel again.',
                  )}
            </p>
          </div>
        )}
        {error || blocked ? (
          <p role="alert" className="break-words text-sm text-red-800">
            {error || conflict}
          </p>
        ) : null}
        <div className="flex flex-wrap justify-end gap-3">
          <button disabled={saving} type="button" className={secondary} onClick={() => onClose()}>
            {t('取消', 'Cancel')}
          </button>
          <button
            type="submit"
            disabled={!current || !!blocked || saving || !!error || (!!release && !message.trim())}
            className={primary}
          >
            {saving && <LoaderCircle size={15} className="animate-spin" />}
            {t('确认', 'Confirm')} · {title}
          </button>
        </div>
      </form>
    </dialog>
  );
}
