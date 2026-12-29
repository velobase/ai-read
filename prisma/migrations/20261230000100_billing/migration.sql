-- Financial state is changed only in a transaction holding the corresponding wallet row.
CREATE TABLE billing_config (
 version int PRIMARY KEY, actor text NOT NULL, reason text NOT NULL,
 at timestamptz NOT NULL DEFAULT now(), config jsonb NOT NULL
);
CREATE TABLE billing_wallet (
 id text PRIMARY KEY, owner text UNIQUE REFERENCES "User"(id) ON DELETE CASCADE,
 invite text UNIQUE NOT NULL, invited_by text REFERENCES billing_wallet(id) ON DELETE SET NULL,
 tags text[] NOT NULL DEFAULT '{}', created timestamptz NOT NULL DEFAULT now(), first_offer timestamptz,
 turns int NOT NULL DEFAULT 0, qualified boolean NOT NULL DEFAULT false, welcomed boolean NOT NULL DEFAULT false
);
CREATE TABLE billing_identity (
 account_token text PRIMARY KEY, wallet text NOT NULL REFERENCES billing_wallet(id) ON DELETE CASCADE,
 original text UNIQUE NOT NULL, created timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX ON billing_identity(wallet);
CREATE TABLE billing_bucket (
 wallet text NOT NULL REFERENCES billing_wallet(id) ON DELETE CASCADE, id text NOT NULL,
 kind text NOT NULL CHECK(kind IN ('permanent','subscription','limited','reward')),
 amount bigint NOT NULL DEFAULT 0 CHECK (amount >= 0), expires timestamptz,
 PRIMARY KEY(wallet,id)
);
CREATE TABLE billing_ledger (
 id bigserial PRIMARY KEY, wallet text NOT NULL REFERENCES billing_wallet(id) ON DELETE CASCADE,
 bucket text NOT NULL, kind text NOT NULL, action text NOT NULL, amount bigint NOT NULL,
 ref text NOT NULL, at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX ON billing_ledger(wallet,id DESC);
CREATE TABLE billing_operation (
 wallet text NOT NULL REFERENCES billing_wallet(id) ON DELETE CASCADE, key text NOT NULL,
 operation text NOT NULL, actor text NOT NULL, reason text NOT NULL, data jsonb NOT NULL DEFAULT '{}',
 at timestamptz NOT NULL DEFAULT now(), PRIMARY KEY(wallet,key)
);
CREATE TABLE billing_subscription (
 platform text NOT NULL, source text NOT NULL, wallet text NOT NULL REFERENCES billing_wallet(id) ON DELETE CASCADE,
 sku text NOT NULL, starts timestamptz NOT NULL, ends timestamptz NOT NULL, renewing boolean NOT NULL,
 updated timestamptz NOT NULL, plan jsonb NOT NULL, PRIMARY KEY(platform,source)
);
CREATE INDEX ON billing_subscription(wallet,ends);
CREATE TABLE billing_purchase (
 platform text NOT NULL, txn text NOT NULL, wallet text NOT NULL REFERENCES billing_wallet(id) ON DELETE CASCADE,
 source text, sku text NOT NULL, at timestamptz NOT NULL, amount bigint NOT NULL, currency text NOT NULL,
 credited bigint NOT NULL, reversed bigint NOT NULL DEFAULT 0, refunded bigint NOT NULL DEFAULT 0,
 campaign text NOT NULL, bonus bigint NOT NULL, original_bucket text NOT NULL, period_start timestamptz,
 PRIMARY KEY(platform,txn)
);
CREATE INDEX ON billing_purchase(wallet,at);
CREATE TABLE billing_event (
 platform text NOT NULL, id text NOT NULL, wallet text NOT NULL REFERENCES billing_wallet(id) ON DELETE CASCADE,
 type text NOT NULL, at timestamptz NOT NULL, PRIMARY KEY(platform,id)
);
CREATE TABLE billing_order (
 id text PRIMARY KEY, type text NOT NULL, status text NOT NULL DEFAULT 'PENDING'
 CHECK(status IN ('PENDING','FULFILLED','CANCELLED','EXPIRED','REFUNDED')),
 amount int NOT NULL CHECK(amount>=0), currency text NOT NULL,
 quantity int NOT NULL DEFAULT 1 CHECK(quantity>0), updated timestamptz NOT NULL DEFAULT now(), deleted_at timestamptz,
 wallet text NOT NULL REFERENCES billing_wallet(id) ON DELETE CASCADE, key text NOT NULL,
 platform text NOT NULL, sku text NOT NULL, offer jsonb NOT NULL, version int NOT NULL,
 wall text NOT NULL, variant text NOT NULL, at timestamptz NOT NULL DEFAULT now(), paid boolean NOT NULL DEFAULT false,
 expires timestamptz NOT NULL, UNIQUE(wallet,key)
);
CREATE INDEX ON billing_order(wallet,platform,sku,at DESC);
CREATE INDEX ON billing_order(wallet,at DESC,id DESC);
CREATE INDEX ON billing_order(at DESC,id DESC);
CREATE INDEX ON billing_order(status,expires);
CREATE TABLE billing_payment (
 id text PRIMARY KEY, order_id text NOT NULL REFERENCES billing_order(id) ON DELETE CASCADE,
 wallet text NOT NULL REFERENCES billing_wallet(id) ON DELETE CASCADE,
 amount int NOT NULL CHECK(amount>=0), currency text NOT NULL, gateway text NOT NULL,
 status text NOT NULL DEFAULT 'PENDING' CHECK(status IN ('PENDING','SUCCEEDED','FAILED','EXPIRED','REFUNDED','REQUIRES_ACTION')),
 txn text, source text, recurring boolean NOT NULL, extra jsonb NOT NULL DEFAULT '{}',
 expires timestamptz NOT NULL, at timestamptz NOT NULL DEFAULT now(), updated timestamptz NOT NULL DEFAULT now(),
 deleted_at timestamptz, UNIQUE(gateway,txn), UNIQUE(order_id,id)
);
CREATE INDEX ON billing_payment(wallet,at DESC);
CREATE INDEX ON billing_payment(gateway,source);
CREATE INDEX ON billing_payment(status,expires);
-- Append-only signed amounts, with no wallet ID or store credentials.
-- Erasure removes the account link while financial totals remain reconcilable.
CREATE TABLE billing_payment_transaction (
 id text PRIMARY KEY, gateway text NOT NULL, external_id text NOT NULL, kind text NOT NULL, amount bigint NOT NULL,
 currency text NOT NULL, order_id text NOT NULL, payment_id text NOT NULL, source text, txn text NOT NULL,
 occurred_at timestamptz NOT NULL, event_id text NOT NULL, at timestamptz NOT NULL DEFAULT now(),
 UNIQUE(gateway,external_id)
);
CREATE INDEX ON billing_payment_transaction(order_id);
CREATE INDEX ON billing_payment_transaction(payment_id);
CREATE INDEX ON billing_payment_transaction(gateway,txn);
CREATE INDEX ON billing_payment_transaction(occurred_at);
ALTER TABLE billing_purchase
 ADD COLUMN order_id text NOT NULL UNIQUE,
 ADD COLUMN payment_id text NOT NULL UNIQUE,
 ADD COLUMN completed_at timestamptz NOT NULL DEFAULT now(),
 ADD FOREIGN KEY(order_id,payment_id) REFERENCES billing_payment(order_id,id) ON DELETE CASCADE;
CREATE TABLE billing_subscription_cycle (
 id text PRIMARY KEY, platform text NOT NULL, source text NOT NULL, sequence_number int NOT NULL,
 payment_id text NOT NULL UNIQUE REFERENCES billing_payment(id) ON DELETE CASCADE, type text NOT NULL,
 status text NOT NULL, starts timestamptz NOT NULL, expires timestamptz NOT NULL, plan jsonb NOT NULL,
 UNIQUE(platform,source,sequence_number)
);
CREATE TABLE billing_subscription_delivery (
 payment_id text PRIMARY KEY REFERENCES billing_purchase(payment_id) ON DELETE CASCADE,
 cycle_id text UNIQUE NOT NULL REFERENCES billing_subscription_cycle(id) ON DELETE CASCADE,
 plan jsonb NOT NULL, created timestamptz NOT NULL DEFAULT now(), completed_at timestamptz
);
CREATE INDEX ON billing_subscription_cycle(status,expires);
CREATE TABLE billing_delivery_effect (
 payment_id text NOT NULL REFERENCES billing_purchase(payment_id) ON DELETE CASCADE,
 effect_key text NOT NULL, result jsonb NOT NULL, completed_at timestamptz NOT NULL DEFAULT now(),
 PRIMARY KEY(payment_id,effect_key)
);
CREATE TABLE billing_exposure (
 wallet text NOT NULL REFERENCES billing_wallet(id) ON DELETE CASCADE, version int NOT NULL, wall text NOT NULL,
 variant text NOT NULL, kind text NOT NULL, sku text NOT NULL, at timestamptz NOT NULL DEFAULT now(),
 PRIMARY KEY(wallet,version,wall,variant,kind,sku)
);
CREATE TABLE billing_hold (
 id text PRIMARY KEY, wallet text NOT NULL REFERENCES billing_wallet(id) ON DELETE CASCADE,
 key text NOT NULL, action text NOT NULL, amount bigint NOT NULL, parts jsonb NOT NULL,
 quota text NOT NULL, state text NOT NULL CHECK(state IN ('open','settled','released')),
 quote jsonb NOT NULL, usage jsonb, charged bigint, created timestamptz NOT NULL DEFAULT now(),
 touched timestamptz NOT NULL DEFAULT now(), UNIQUE(wallet,key)
);
CREATE INDEX ON billing_hold(wallet,state,touched);
CREATE INDEX ON billing_hold(wallet,action,quota);
CREATE INDEX billing_hold_open ON billing_hold(touched) WHERE state='open';
-- Only a reservation outstanding at refund time can be earmarked.
CREATE TABLE billing_clawback (
 hold_id text REFERENCES billing_hold(id) ON DELETE CASCADE,
 platform text NOT NULL, txn text NOT NULL, amount bigint NOT NULL CHECK (amount>0),
 FOREIGN KEY(platform,txn) REFERENCES billing_purchase(platform,txn) ON DELETE CASCADE,
 PRIMARY KEY(hold_id,platform,txn)
);
CREATE INDEX ON billing_clawback(platform,txn);
CREATE TABLE billing_progress (
 wallet text NOT NULL REFERENCES billing_wallet(id) ON DELETE CASCADE, event text NOT NULL, subject text NOT NULL,
 at timestamptz NOT NULL DEFAULT now(), PRIMARY KEY(wallet,event,subject)
);
CREATE INDEX ON billing_progress(wallet,event,at);
CREATE TABLE billing_claim (
 wallet text NOT NULL REFERENCES billing_wallet(id) ON DELETE CASCADE, task text NOT NULL, subject text NOT NULL,
 at timestamptz NOT NULL DEFAULT now(), PRIMARY KEY(wallet,task,subject)
);
CREATE TABLE billing_guest_limit (key text PRIMARY KEY, used int NOT NULL, expires timestamptz NOT NULL);
CREATE INDEX ON billing_guest_limit(expires);

ALTER TABLE billing_purchase ADD COLUMN refund_at timestamptz;
ALTER TABLE billing_purchase ADD COLUMN plan jsonb;
ALTER TABLE billing_purchase ADD COLUMN ends timestamptz;
