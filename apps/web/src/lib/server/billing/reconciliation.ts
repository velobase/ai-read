import 'server-only';
import { randomUUID } from 'node:crypto';
import type { Platform } from '@/api-client/billing';
import { database } from '@/prisma/database';
import { Prisma } from '@/prisma/generated/client';
import { logException } from '@/logger';
import { transact } from './ledger';
import { paymentStatus, reconcileOrder, reconcileChannel, reconcileEvidence } from './payments';
import type { WorkState, WorkKind } from './reconciliation-api';

function channels() {
  const status = paymentStatus();
  return (['web', 'ios', 'android'] as const).filter((p) =>
    p === 'web' ? status.stripe : status[p],
  );
}

// Writers use a partial unique index so overlapping scheduled runs, manual
// retries and rolling deploys cannot create two live requests per target.
export async function scanPayments() {
  const enabled = channels();
  if (!enabled.length) return;
  const platforms = Prisma.join(enabled);
  await database.$executeRaw`INSERT INTO billing_reconcile(target,kind,platform,order_id,evidence_id,reason)
 SELECT 'proof:'||id,'order',platform,order_id,id,'Retry native verification'
 FROM billing_store_evidence WHERE status='PENDING' AND updated_at<now()-interval '5 minutes' AND platform IN (${platforms})
 ON CONFLICT DO NOTHING`;
  await database.$executeRaw`INSERT INTO billing_reconcile(target,kind,platform,order_id,reason)
 SELECT 'order:'||o.id,'order',o.platform,o.id,'Unconfirmed payment'
 FROM billing_order o
 WHERE o.deleted_at IS NULL AND o.platform IN (${platforms})
 AND o.at<=now()-interval '5 minutes'
 AND (o.status='PENDING' OR (o.status='EXPIRED' AND o.expires>now()-interval '48 hours'))
 AND EXISTS(SELECT 1 FROM billing_payment p WHERE p.order_id=o.id AND p.deleted_at IS NULL AND p.status IN ('PENDING','EXPIRED','REQUIRES_ACTION','SUCCEEDED'))
 AND NOT EXISTS(SELECT 1 FROM billing_store_evidence e WHERE e.order_id=o.id AND e.status='PENDING')
 AND NOT EXISTS(SELECT 1 FROM billing_reconcile r WHERE r.target='order:'||o.id AND r.updated_at>now()-CASE WHEN o.status='EXPIRED' THEN interval '55 minutes' ELSE interval '9 minutes' END)
 ON CONFLICT DO NOTHING`;
  // Retry unresolved technical failures even after a long Redis outage.
  await database.$executeRaw`INSERT INTO billing_reconcile(target,kind,platform,order_id,reason)
 SELECT DISTINCT 'order:'||r.order_id,'order',r.platform,r.order_id,'Retry failed reconciliation'
 FROM billing_reconcile r WHERE r.state IN ('failed','mismatch') AND r.resolved_at IS NULL
 AND r.order_id IS NOT NULL AND r.evidence_id IS NULL AND r.platform IN (${platforms})
 AND r.updated_at<now()-interval '30 minutes' ON CONFLICT DO NOTHING`;
}

export async function hourlyReconciliation() {
  const enabled = channels();
  for (const platform of enabled) {
    await database.$executeRaw`INSERT INTO billing_reconcile(target,kind,platform,reason)
   VALUES(${'channel:' + platform},'channel',${platform},'Verify provider history') ON CONFLICT DO NOTHING`;
  }
  // Provider charges may be missing locally. Probe the most recent known
  // cycle when an expected renewal, trial conversion or grace period is due.
  if (enabled.length)
    await database.$executeRaw`INSERT INTO billing_reconcile(target,kind,platform,order_id,reason)
 SELECT 'order:'||last.order_id,'subscription',s.platform,last.order_id,'Renewal or trial check'
 FROM billing_subscription s CROSS JOIN LATERAL(
   SELECT p.order_id FROM billing_purchase p WHERE p.wallet=s.wallet AND p.platform=s.platform AND p.source=s.source
   ORDER BY p.period_start DESC NULLS LAST,p.at DESC LIMIT 1
 ) last
 WHERE s.platform IN (${Prisma.join(enabled)}) AND s.ends<=now()+interval '1 hour'
 AND (s.ends>now()-interval '7 days' OR s.renewing)
 ON CONFLICT DO NOTHING`;
  await database.$executeRaw`INSERT INTO billing_reconcile(target,kind,platform,order_id,reason)
 SELECT 'order:'||order_id,'audit',platform,order_id,issue FROM billing_order_discrepancy WHERE issue IS NOT NULL ON CONFLICT DO NOTHING`;
  // Close stale "waiting for the store" notices when a callback settled the
  // payment or when an expired, never-paid checkout ages out of the scan.
  await database.$executeRaw`UPDATE billing_reconcile r SET resolved_at=now() FROM billing_order o
 WHERE r.order_id=o.id AND r.state='pending' AND r.resolved_at IS NULL AND r.evidence_id IS NULL
 AND (o.paid OR o.status='CANCELLED' OR (o.status='EXPIRED' AND o.expires<now()-interval '48 hours'))`;
}

type Work = {
  id: string;
  kind: WorkKind;
  order_id: string | null;
  platform: Platform;
  target: string;
  evidence_id: string | null;
  attempts: number;
};
type Outcome = { outcome: WorkState; reason: string };

async function providerWindow(platform: Platform): Promise<Outcome> {
  if (!channels().includes(platform))
    return { outcome: 'unavailable', reason: 'Provider credentials missing' };
  const to = new Date();
  // Persist the lower bound even on the first failed scan. Newer windows
  // must still be inspected when one old payment requires human attention.
  await database.$executeRaw`INSERT INTO billing_reconcile_cursor(platform,through_at)
 VALUES(${platform},now()-interval '48 hours') ON CONFLICT DO NOTHING`;
  const [cursor] = await database.$queryRaw<
    { through_at: Date }[]
  >`SELECT through_at FROM billing_reconcile_cursor WHERE platform=${platform}`;
  const start = Math.min(+to, +cursor.through_at) - 600000;
  let checked = 0,
    issues = 0;
  const errors: unknown[] = [];
  for (let end = +to; end > start; end -= 86400000) {
    const from = new Date(Math.max(start, end - 86400000));
    try {
      const batch = await reconcileChannel(platform, from, new Date(end));
      checked += batch.checked;
      issues += batch.issues;
    } catch (error) {
      logException('billing.reconciliation.window', error, { platform, from, to: new Date(end) });
      errors.push(error);
    }
  }
  if (errors.length)
    throw new AggregateError(errors, 'Provider reconciliation failed for ' + platform);
  if (!issues)
    await database.$executeRaw`UPDATE billing_reconcile_cursor SET through_at=greatest(through_at,${to}),last_success=now() WHERE platform=${platform}`;
  return {
    outcome: issues ? 'mismatch' : 'verified',
    reason: JSON.stringify({ from: new Date(start), to, checked, issues }),
  };
}

async function execute(work: Work): Promise<Outcome> {
  if (work.kind === 'channel') return providerWindow(work.platform);
  const result = work.evidence_id
    ? await reconcileEvidence(work.evidence_id)
    : await reconcileOrder(work.order_id!);
  if (work.order_id) {
    const [row] = await database.$queryRaw<
      { issue: string | null }[]
    >`SELECT issue FROM billing_order_discrepancy WHERE order_id=${work.order_id}`;
    if (row?.issue) return { outcome: 'mismatch', reason: row.issue };
  }
  return result;
}

export async function runReconciliation(id: string, lastAttempt: boolean) {
  const lease = randomUUID();
  const [work] = await database.$queryRaw<
    Work[]
  >`UPDATE billing_reconcile SET state='running',attempts=attempts+1,
  updated_at=now(),lease_id=${lease},lease_until=now()+interval '3 minutes'
  WHERE id=${id} AND state='queued' RETURNING id,kind,platform,order_id,target,evidence_id,attempts`;
  if (!work) return;
  const timer = setInterval(() => {
    void database.$executeRaw`UPDATE billing_reconcile SET lease_until=now()+interval '3 minutes' WHERE id=${id} AND lease_id=${lease} AND state='running'`.catch(
      (error) => logException('billing.work.renew', error, { id, lease }),
    );
  }, 30000);
  timer.unref();
  async function finish(state: WorkState, detail: string) {
    await transact(async (tx) => {
      const changed =
        await tx.$executeRaw`UPDATE billing_reconcile SET state=${state},updated_at=now(),lease_id=NULL,lease_until=NULL,detail=${detail},
    dispatch_after=now()+interval '2 minutes' WHERE id=${id} AND lease_id=${lease} AND state='running'`;
      if (changed && state !== 'queued')
        await tx.$executeRaw`UPDATE billing_reconcile SET resolved_at=now()
    WHERE target=${work.target} AND id<>${id} AND resolved_at IS NULL AND state IN ('unavailable','pending','failed','mismatch')`;
    });
  }
  try {
    const result = await execute(work);
    await finish(result.outcome, result.reason);
  } catch (error) {
    logException('billing.reconciliation.execute', error, {
      jobId: id,
      orderId: work.order_id,
      kind: work.kind,
      platform: work.platform,
      attempt: work.attempts,
    });
    await finish(
      lastAttempt ? 'failed' : 'queued',
      lastAttempt ? 'Verification failed, see protected worker logs' : 'Retry scheduled',
    );
    throw error;
  } finally {
    clearInterval(timer);
  }
}
