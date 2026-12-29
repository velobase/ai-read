import 'server-only';
import { randomUUID } from 'node:crypto';
import { Prisma } from '@/prisma/generated/client';
import type { Platform } from '@/api-client/billing';
import { database } from '@/prisma/database';
import { BillingError } from './config';
import { transact } from './ledger';
import { paymentStatus } from './payments-common';

export type WorkKind = 'manual' | 'order' | 'subscription' | 'channel' | 'audit';
export type WorkState =
  'queued' | 'running' | 'verified' | 'pending' | 'unavailable' | 'failed' | 'mismatch';
export type ReconciliationJob = {
  id: string;
  orderId: string | null;
  kind: WorkKind;
  platform: Platform;
  state: WorkState;
  actor: string;
  reason: string;
  detail: string;
  attempts: number;
  createdAt: string;
  updatedAt: string;
  resolvedAt: string | null;
};
export type ReconciliationStatus = {
  worker: { online: boolean; heartbeat: string | null };
  pending: number;
  failed: number;
  channels: Record<Platform, { configured: boolean; lastSuccess: string | null }>;
  jobs: ReconciliationJob[];
};

// Committing the request before queue delivery lets operators submit work while Redis is recovering.
export async function enqueueOrder(
  orderId: string,
  actor: string,
  reason: string,
): Promise<{ id: string; state: string }> {
  if (!actor || !orderId || !reason.trim() || reason.length > 1500)
    throw new BillingError('invalid_request', '请填写补单原因');
  return transact(async (tx) => {
    const [order] = await tx.$queryRaw<
      { platform: Platform }[]
    >`SELECT platform FROM billing_order WHERE id=${orderId} AND deleted_at IS NULL FOR KEY SHARE`;
    if (!order) throw new BillingError('not_found', '找不到订单', 404);
    const target = 'order:' + orderId;
    const [request] = await tx.$queryRaw<
      { id: string; state: WorkState }[]
    >`INSERT INTO billing_reconcile(id,target,kind,platform,order_id,actor,reason)
    VALUES(${randomUUID()},${target},'manual',${order.platform},${orderId},${actor},${reason.trim()})
    ON CONFLICT(target) WHERE state IN ('queued','running') DO UPDATE SET dispatch_after=LEAST(billing_reconcile.dispatch_after,now()) RETURNING id,state`;
    return request;
  });
}
export async function reconciliationStatus(orderId?: string): Promise<ReconciliationStatus> {
  const filter = orderId ? Prisma.sql`WHERE order_id=${orderId}` : Prisma.empty;
  const [heart] = await database.$queryRaw<
    { heartbeat: Date; online: boolean }[]
  >`SELECT heartbeat,heartbeat>now()-interval '90 seconds' AS online FROM billing_worker_heartbeat WHERE name='billing'`;
  const [counts] = await database.$queryRaw<
    { pending: number; failed: number }[]
  >`SELECT count(*) FILTER(WHERE state IN ('queued','running','pending'))::int pending,count(*) FILTER(WHERE state IN ('failed','mismatch','unavailable'))::int failed FROM billing_reconcile WHERE resolved_at IS NULL ${orderId ? Prisma.sql`AND order_id=${orderId}` : Prisma.empty}`;
  const cursors = await database.$queryRaw<
    { platform: Platform; last_success: Date | null }[]
  >`SELECT platform,last_success FROM billing_reconcile_cursor`;
  const status = paymentStatus();
  const channel = (platform: Platform) => ({
    configured: platform === 'web' ? status.stripe : status[platform],
    lastSuccess: cursors.find((c) => c.platform === platform)?.last_success?.toISOString() ?? null,
  });
  type Row = Omit<ReconciliationJob, 'createdAt' | 'updatedAt' | 'resolvedAt'> & {
    created_at: Date;
    updated_at: Date;
    resolved_at: Date | null;
  };
  const rows = await database.$queryRaw<
    Row[]
  >`SELECT id,order_id AS "orderId",kind,platform,state,actor,reason,detail,attempts,created_at,updated_at,resolved_at FROM billing_reconcile ${filter}
 ORDER BY (resolved_at IS NULL AND state IN ('failed','mismatch','unavailable')) DESC,updated_at DESC LIMIT 50`;
  return {
    ...counts,
    worker: { online: !!heart?.online, heartbeat: heart?.heartbeat.toISOString() ?? null },
    channels: { web: channel('web'), ios: channel('ios'), android: channel('android') },
    jobs: rows.map(({ created_at, updated_at, resolved_at, ...r }) => ({
      ...r,
      resolvedAt: resolved_at?.toISOString() ?? null,
      createdAt: created_at.toISOString(),
      updatedAt: updated_at.toISOString(),
    })),
  };
}
