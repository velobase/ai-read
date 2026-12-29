import { apiFetch } from '@/lib/api-fetch';
import { credentialText } from '@/lib/billing-constraints';
import { createContext, useContext } from 'react';
import type { AdminConfig, AdminWallet, BillingConfig } from '@/api-client/billing';
import type { Translate } from '../admin-language';

type ConfigRequest =
  | { op: 'validate'; config: unknown; target?: number; version: number; reason: string }
  | { op: 'publish'; config: BillingConfig; version: number; reason: string }
  | { op: 'rollback'; target: number; version: number; reason: string };
export type Adjustment = { user: string; reason: string } & (
  | { op: 'adjust'; delta: number }
  | { op: 'grant'; sku: string; days: number; credits?: number }
  | { op: 'tags'; tags: string[] }
);
type UserRequest = { op: 'user'; user: string; cursor?: string } | (Adjustment & { key: string });

export const AdminActor = createContext('');
export function useAdminRequest() {
  const actor = useContext(AdminActor);
  function send(t: Translate, body?: ConfigRequest, signal?: AbortSignal): Promise<AdminConfig>;
  function send(t: Translate, body: UserRequest, signal?: AbortSignal): Promise<AdminWallet>;
  function send(t: Translate, body?: ConfigRequest | UserRequest, signal?: AbortSignal) {
    return request(actor, t, body, signal);
  }
  return send;
}

const credentialKey =
  /(?:[a-z]key(?:id)?|secret|password|accesstoken|refreshtoken|authorization|serviceaccount(?:json)?|signedpayload|issuerid|credential[s]?)$/i;
function forbidden(key: string) {
  return (
    ['__proto__', 'prototype', 'constructor'].includes(key) ||
    credentialKey.test(key.replace(/[\s_-]/g, ''))
  );
}
export function safeDraft(t: Translate, value: unknown) {
  function inspect(item: unknown): boolean {
    if (typeof item === 'string') return credentialText.test(item);
    if (!item || typeof item !== 'object') return false;
    return Object.entries(item).some(([key, entry]) => forbidden(key) || inspect(entry));
  }
  if (
    inspect(value) ||
    (typeof value === 'string' &&
      Array.from(value.matchAll(/"([^"]+)"\s*:/g)).some((match) => forbidden(match[1])))
  )
    throw new Error(
      t(
        '内容含有凭据或不允许的字段，无法在后台显示或保存。',
        'Credentials or unsafe fields cannot be displayed or saved here.',
      ),
    );
}
export function readJSON(t: Translate, raw: string) {
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch (cause) {
    throw new Error(
      t(
        'JSON 语法错误，请检查逗号、引号和括号。',
        'Invalid JSON. Check commas, quotes and brackets.',
      ),
      { cause },
    );
  }
  safeDraft(t, parsed);
  return parsed;
}
export function ensureNumbers(t: Translate, config: BillingConfig) {
  JSON.stringify(config, (key, value) => {
    if (typeof value === 'number' && !Number.isFinite(value))
      throw new Error(t('请补全数值字段', 'Complete the numeric field') + ' · ' + key);
    return value;
  });
}
export function errorText(error: unknown, t: Translate) {
  return error instanceof Error
    ? error.message
    : t('操作失败，请重试。', 'Request failed. Try again.');
}
async function request(
  actor: string,
  t: Translate,
  body?: ConfigRequest | UserRequest,
  signal?: AbortSignal,
) {
  if (body) safeDraft(t, body);
  const response = await apiFetch('/api/admin/billing', {
    method: body ? 'POST' : 'GET',
    headers: { 'X-Reader-User': actor, ...(body ? { 'Content-Type': 'application/json' } : {}) },
    body: body ? JSON.stringify(body) : undefined,
    cache: 'no-store',
    signal,
  });
  let data;
  try {
    data = await response.json();
  } catch (cause) {
    throw new Error(
      t(
        '未收到有效响应，请先核对版本或流水再重试。',
        'Invalid response. Check version or ledger before retrying.',
      ),
      { cause },
    );
  }
  safeDraft(t, data);
  if (response.ok) return data;
  const id = response.headers.get('x-request-id');
  const summary =
    response.status === 401
      ? t('登录账号已变更，请重新加载页面。', 'Your signed-in account changed. Reload the page.')
      : response.status === 403
        ? t('需要管理员权限。', 'Administrator access required.')
        : response.status === 409 &&
            (body?.op === 'publish' || body?.op === 'rollback' || body?.op === 'validate')
          ? t(
              '线上版本已变化。请先导出草稿，刷新后重新对比。',
              'The live version changed. Export your draft, refresh and compare again.',
            )
          : typeof data.error === 'string'
            ? data.error
            : t('操作失败。', 'Request failed.');
  const issues = Array.isArray(data.issues)
    ? data.issues.filter((x: unknown) => typeof x === 'string')
    : [];
  const labels: Record<string, string> = {
    products: t('商品', 'Product'),
    actions: t('计费项目', 'Action'),
    models: t('模型', 'Model'),
    walls: t('付费墙', 'Wall'),
    tasks: t('奖励任务', 'Task'),
    campaigns: t('促销活动', 'Campaign'),
    mappings: t('渠道', 'Mapping'),
    variants: t('分组', 'Variant'),
    benefits: t('权益', 'Benefit'),
  };
  const explain = (issue: string) =>
    issue
      .replace(
        /(?:^|\.)(products|actions|models|walls|tasks|campaigns|mappings|variants|benefits)\.(\d+)/g,
        (_, section: string, i: string) => ' ' + labels[section] + ' #' + (Number(i) + 1),
      )
      .trim();
  throw new Error([summary, ...issues.map(explain), id].filter(Boolean).join('\n'));
}
