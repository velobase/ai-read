import 'server-only';
import { z } from 'zod';
import type { AdminConfig, AdminWallet, BillingHistory, BillingConfig } from '@/api-client/billing';
import { BillingError, normalizeConfig, validateConfig, vertexProject } from './config';
import {
  balance,
  debit,
  getConfig,
  history,
  lockWallet,
  membership,
  move,
  operation,
  transact,
  type Tx,
} from './ledger';
import { paymentStatus } from './payments-common';
import { day } from './catalog';

const adminRequest = z.object({
  op: z.enum(['validate', 'publish', 'rollback', 'user', 'adjust', 'grant', 'tags']),
  version: z.int().nonnegative().optional(),
  target: z.int().nonnegative().optional(),
  config: z.unknown().optional(),
  reason: z.string().trim().max(1500).default(''),
  user: z.string().trim().max(340).default(''),
  key: z.uuid().optional(),
  cursor: z.string().default(''),
  sku: z.string().default(''),
  days: z.int().min(1).max(3650).optional(),
  credits: z.int().min(0).max(2147483647).optional(),
  delta: z.int().min(-2147483647).max(2147483647).optional(),
  tags: z.array(z.string().trim().min(1).max(300)).optional(),
});
async function state(tx: Tx, candidate?: BillingConfig): Promise<AdminConfig> {
  const { version, config } = await getConfig(tx);
  const records = await tx.$queryRaw<
    (Omit<BillingHistory, 'at'> & { at: Date })[]
  >`SELECT * FROM billing_config ORDER BY version DESC LIMIT 100`;
  const { stripe: web, ios, android } = paymentStatus();
  const experiments = await tx.$queryRaw<AdminConfig['experiments']>`SELECT wall,variant,
 count(DISTINCT wallet) FILTER(WHERE kind='view')::int views,count(DISTINCT wallet) FILTER(WHERE kind='select')::int selections,
 count(DISTINCT wallet) FILTER(WHERE kind='purchase')::int purchases FROM billing_exposure WHERE version=${version} GROUP BY wall,variant ORDER BY wall,variant`;
  return {
    config: candidate ? normalizeConfig(candidate) : config,
    version,
    vertexProject: vertexProject(),
    payments: { web, ios, android },
    experiments,
    history: records.map((r) => ({
      ...r,
      config: normalizeConfig(r.config),
      at: r.at.toISOString(),
    })),
  };
}

// Removing a payment identifier would strand deferred purchases and renewal callbacks.
// Preserve identifiers added since the requested version, but take them off sale.
function restoreConfig(target: BillingConfig, current: BillingConfig) {
  const config = structuredClone(normalizeConfig(target));
  for (const newer of current.products) {
    if (!newer.mappings.length) continue;
    let product = config.products.find((p) => p.sku === newer.sku);
    if (!product) {
      product = { ...newer, enabled: false, changeTo: [], mappings: [] };
      config.products.push(product);
    }
    for (const m of newer.mappings) {
      if (
        !product.mappings.some(
          (existing) => existing.platform === m.platform && existing.productId === m.productId,
        )
      )
        product.mappings.push({ ...m, enabled: false });
    }
  }
  const needed = new Set(config.products.flatMap((p) => p.benefits.map((b) => b.action)));
  for (const a of current.actions)
    if (needed.has(a.id) && !config.actions.some((x) => x.id === a.id))
      config.actions.push({ ...a, enabled: false });
  return config;
}

export async function adminBilling(
  actor: string,
  input?: unknown,
): Promise<AdminConfig | AdminWallet> {
  if (input === undefined) return transact((tx) => state(tx));
  const q = adminRequest.parse(input);
  return transact(async (tx) => {
    const op = q.op;
    if (!['validate', 'user'].includes(op) && !q.reason)
      throw new BillingError('reason', '请填写操作原因');
    if (['validate', 'publish', 'rollback'].includes(op)) {
      if (op !== 'validate')
        await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext('bypage.billing.config'))`;
      const current = await getConfig(tx);
      if (current.version !== q.version)
        throw new BillingError('conflict', '配置已更新，请重新载入后再发布', 409);
      const rollback = op === 'rollback' || (op === 'validate' && q.target !== undefined);
      let target = q.config;
      if (rollback) {
        const [old] = await tx.$queryRaw<
          { config: BillingConfig }[]
        >`SELECT config FROM billing_config WHERE version=${q.target ?? -1}`;
        if (!old) throw new BillingError('version', '该配置版本不存在');
        target = restoreConfig(old.config, current.config);
      }
      const config = validateConfig(target, current.config);
      if (op === 'validate') return state(tx, config);
      if (current.version === 0)
        await tx.$executeRaw`INSERT INTO billing_config(version,actor,reason,config) VALUES(0,'system','初始配置',${JSON.stringify(current.config)}::jsonb) ON CONFLICT DO NOTHING`;
      const reason = op === 'rollback' ? '回滚至 v' + q.target + ' · ' + q.reason : q.reason;
      await tx.$executeRaw`INSERT INTO billing_config(version,actor,reason,config) VALUES(${current.version + 1},${actor},${reason},${JSON.stringify(config)}::jsonb)`;
      return state(tx);
    }
    if (!q.user) throw new BillingError('user', '需要账号或邮箱');
    const user = await tx.user.findFirst({
      where: q.user.includes('@')
        ? { email: { equals: q.user, mode: 'insensitive' } }
        : { id: q.user },
      select: { id: true, email: true },
    });
    if (!user) throw new BillingError('user_not_found', '未找到用户', 404);
    const { id, email } = user;
    const p = await lockWallet(tx, id);
    if (op !== 'user') {
      if (!q.key) throw new BillingError('key', '需要请求标识');
      const key = 'admin:' + q.key;
      if (await operation(tx, id, key, op, actor, q.reason, q)) {
        if (op === 'tags' && q.tags) {
          p.tags = [...new Set(q.tags)];
          await tx.$executeRaw`UPDATE billing_wallet SET tags=${p.tags}::text[] WHERE id=${id}`;
        } else if (op === 'adjust' && q.delta) {
          if (q.delta > 0) await move(tx, id, 'permanent', q.delta, 'adjust', 'admin', key);
          else await debit(tx, id, -q.delta, 'adjust', 'admin', key, 'permanent');
        } else if (op === 'grant' && q.days) {
          const { config } = await getConfig(tx);
          const plan = config.products.find((p) => p.sku === q.sku && p.kind === 'subscription');
          if (!plan) throw new BillingError('unknown_plan', '会员方案不存在');
          const [last] = await tx.$queryRaw<
            { ends: Date; sku: string }[]
          >`SELECT ends,sku FROM billing_subscription WHERE wallet=${id} AND platform='admin' AND ends>now() ORDER BY ends DESC LIMIT 1`;
          const start = last?.sku === plan.sku ? last.ends : new Date();
          const end = new Date(+start + q.days * day);
          await tx.$executeRaw`INSERT INTO billing_subscription(wallet,platform,source,sku,starts,ends,renewing,updated,plan) VALUES(${id},'admin',${key},${plan.sku},${start},${end},false,now(),${JSON.stringify(plan)}::jsonb)`;
          await move(tx, id, 'subscription:' + key, q.credits ?? plan.credits, 'grant', q.sku, key);
        } else throw new BillingError('invalid', '请填写有效操作参数');
      }
    }
    const records = await tx.$queryRaw<
      { actor: string; reason: string; operation: string; at: Date }[]
    >`SELECT actor,reason,operation,at FROM billing_operation WHERE wallet=${id} AND key LIKE 'admin:%' ORDER BY at DESC LIMIT 50`;
    return {
      userId: id,
      email,
      tags: p.tags,
      wallet: await balance(tx, id),
      member: await membership(tx, id),
      ...(await history(tx, id, q.cursor)),
      audit: records.map((r) => ({ ...r, at: r.at.toISOString() })),
    };
  });
}
