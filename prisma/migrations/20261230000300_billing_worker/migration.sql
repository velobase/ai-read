-- Durable outbox, reconciliation history and recovery watermarks.
-- Queue messages contain a UUID only. No payment credentials or receipts enter Redis.
CREATE TABLE billing_reconcile (
 id text PRIMARY KEY DEFAULT gen_random_uuid()::text,
 target text NOT NULL,
 kind text NOT NULL CHECK (kind IN ('manual','order','subscription','channel','audit')),
 platform text NOT NULL CHECK (platform IN ('web','ios','android')),
 order_id text REFERENCES billing_order(id) ON DELETE CASCADE,
 evidence_id text,
 actor text NOT NULL DEFAULT 'worker',
 reason text NOT NULL,
 detail text NOT NULL DEFAULT '',
 state text NOT NULL DEFAULT 'queued' CHECK (state IN ('queued','running','verified','pending','unavailable','failed','mismatch')),
 attempts int NOT NULL DEFAULT 0,
 created_at timestamptz NOT NULL DEFAULT now(),
 updated_at timestamptz NOT NULL DEFAULT now(),
 dispatch_after timestamptz NOT NULL DEFAULT now(),
 lease_id text,
 lease_until timestamptz,
 resolved_at timestamptz,
 CHECK ((kind='channel' AND order_id IS NULL AND evidence_id IS NULL) OR
        (kind<>'channel' AND (order_id IS NOT NULL OR evidence_id IS NOT NULL)))
);
CREATE UNIQUE INDEX billing_reconcile_active ON billing_reconcile(target) WHERE state IN ('queued','running');
CREATE INDEX ON billing_reconcile(order_id,created_at DESC);
CREATE INDEX ON billing_reconcile(updated_at DESC);
CREATE INDEX ON billing_reconcile(target,updated_at DESC);
CREATE INDEX ON billing_reconcile(dispatch_after) WHERE state='queued';
CREATE INDEX ON billing_reconcile(lease_until) WHERE state='running';
CREATE INDEX ON billing_reconcile(state) WHERE resolved_at IS NULL;
CREATE TABLE billing_reconcile_cursor (
 platform text PRIMARY KEY,
 through_at timestamptz NOT NULL,
 last_success timestamptz
);
CREATE TABLE billing_worker_heartbeat (
 name text PRIMARY KEY,
 instance text NOT NULL,
 heartbeat timestamptz NOT NULL DEFAULT now()
);

-- Look for discrepancies by order and settlement currency. A discrepancy triggers
-- provider verification. Local totals never authorize creating a payment.
CREATE VIEW billing_order_discrepancy AS
 SELECT o.id AS order_id,o.platform,
 CASE
  WHEN o.paid IS DISTINCT FROM (d.payment_id IS NOT NULL)
    OR (o.status IN ('FULFILLED','REFUNDED')) IS DISTINCT FROM o.paid THEN 'order_delivery'
  WHEN EXISTS (SELECT 1 FROM billing_payment p WHERE p.order_id=o.id AND p.status IN ('SUCCEEDED','REFUNDED')
    AND (d.payment_id IS DISTINCT FROM p.id OR d.txn IS DISTINCT FROM p.txn OR p.wallet<>o.wallet))
    THEN 'payment_delivery'
  WHEN d.payment_id IS NOT NULL AND NOT EXISTS (SELECT 1 FROM billing_payment p WHERE p.id=d.payment_id
    AND p.status=CASE WHEN o.status='REFUNDED' THEN 'REFUNDED' ELSE 'SUCCEEDED' END) THEN 'payment_status'
  WHEN d.payment_id IS NOT NULL AND NOT EXISTS (SELECT 1 FROM billing_delivery_effect ef
    WHERE ef.payment_id=d.payment_id AND ef.effect_key='credits'
    AND (ef.result->>'credits')::bigint=d.credited) THEN 'credit_receipt'
  WHEN d.payment_id IS NOT NULL AND o.offer->>'kind'='subscription' AND NOT EXISTS (
    SELECT 1 FROM billing_subscription_delivery s JOIN billing_subscription_cycle c ON c.id=s.cycle_id
    JOIN billing_delivery_effect ef ON ef.payment_id=s.payment_id AND ef.effect_key='membership'
    WHERE s.payment_id=d.payment_id AND s.completed_at IS NOT NULL AND c.payment_id=s.payment_id) THEN 'subscription_delivery'
  WHEN EXISTS (SELECT 1 FROM billing_payment_transaction t WHERE t.order_id=o.id AND
    (t.payment_id IS DISTINCT FROM d.payment_id OR t.currency IS DISTINCT FROM d.currency OR t.txn IS DISTINCT FROM d.txn))
    THEN 'cash_identity'
  WHEN d.payment_id IS NOT NULL AND NOT EXISTS (
    SELECT 1 FROM billing_payment_transaction t WHERE t.payment_id=d.payment_id GROUP BY t.payment_id
    HAVING sum(t.amount)=d.amount-d.refunded
    AND sum(t.amount) FILTER(WHERE t.kind IN ('ONE_OFF_CHARGE','SUBSCRIPTION_INITIAL_CHARGE','SUBSCRIPTION_RENEWAL_CHARGE'))=d.amount
    AND count(*) FILTER(WHERE t.kind IN ('ONE_OFF_CHARGE','SUBSCRIPTION_INITIAL_CHARGE','SUBSCRIPTION_RENEWAL_CHARGE'))=1
  ) THEN 'cash_total'
 END AS issue
 FROM billing_order o LEFT JOIN billing_purchase d ON d.order_id=o.id
 WHERE o.deleted_at IS NULL;
