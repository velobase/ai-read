-- A Stripe customer is private to one wallet and environment. Only the server
-- creates these bindings. Never identify a wallet by a receipt email.
CREATE TABLE billing_stripe_customers (
  user_id text NOT NULL REFERENCES billing_wallet(id) ON DELETE CASCADE,
  live boolean NOT NULL,
  customer text NOT NULL,
  PRIMARY KEY(user_id,live),
  UNIQUE(customer,live),
  UNIQUE(user_id,customer,live)
);

CREATE TABLE billing_stripe_checkouts (
  id text NOT NULL,
  payment_id text PRIMARY KEY,
  user_id text NOT NULL REFERENCES billing_wallet(id) ON DELETE CASCADE,
  live boolean NOT NULL,
  checkout_key text NOT NULL,
  customer text NOT NULL,
  sku text NOT NULL,
  price text NOT NULL,
  currency text NOT NULL,
  amount bigint NOT NULL CHECK(amount > 0),
  period text NOT NULL CHECK(period IN ('once','month','year')),
  session_id text UNIQUE,
  subscription_id text UNIQUE,
  created timestamptz NOT NULL DEFAULT now(),
  FOREIGN KEY(id,payment_id) REFERENCES billing_payment(order_id,id) ON DELETE CASCADE,
  FOREIGN KEY(user_id,customer,live) REFERENCES billing_stripe_customers(user_id,customer,live) ON DELETE CASCADE
);

-- Configurations are shared only by wallets with exactly the same allowed
-- changes. Existing portal sessions must never be modified for other users.
CREATE TABLE billing_stripe_portals (
  live boolean NOT NULL,
  fingerprint text NOT NULL,
  configuration text NOT NULL,
  PRIMARY KEY(live,fingerprint)
);

-- Store only provider references and settlement facts. A holder is an opaque
-- native payment UUID or Stripe customer id. No raw payload, bearer token,
-- or return URL is persisted. Guest merges resolve the holder at processing time.
CREATE TABLE billing_payment_sources (
  platform text NOT NULL,
  source text NOT NULL,
  holder text NOT NULL,
  PRIMARY KEY(platform,source)
);
CREATE TABLE billing_payment_receipts (
  platform text NOT NULL CHECK(platform IN ('web','ios','android')),
  txn text NOT NULL,
  holder text NOT NULL,
  source text,
  sku text NOT NULL,
  amount bigint CHECK(amount >= 0),
  currency text,
  paid_at timestamptz,
  refunded bigint NOT NULL DEFAULT 0 CHECK(refunded >= 0),
  full_refund boolean NOT NULL DEFAULT false,
  refund_at timestamptz,
  refund_event text,
  lifecycle text,
  lifecycle_at timestamptz,
  lifecycle_event text,
  starts timestamptz,
  ends timestamptz,
  PRIMARY KEY(platform,txn),
  FOREIGN KEY(platform,source) REFERENCES billing_payment_sources(platform,source)
);
CREATE TABLE billing_payment_deliveries (
  platform text NOT NULL,
  event_id text NOT NULL,
  txn text NOT NULL,
  received_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY(platform,event_id),
  FOREIGN KEY(platform,txn) REFERENCES billing_payment_receipts(platform,txn)
);

-- Play queries and retries require the original opaque purchase token. Only
-- store authenticated ciphertext. The independent digest binds renewals.
CREATE TABLE billing_play_tokens (
  digest text PRIMARY KEY,
  encrypted text NOT NULL,
  holder text NOT NULL REFERENCES billing_identity(account_token) ON DELETE CASCADE,
  live boolean NOT NULL,
  product text NOT NULL,
  source text,
  finalized boolean NOT NULL DEFAULT false,
  expires timestamptz,
  updated timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX ON billing_play_tokens(holder,expires);
CREATE INDEX ON billing_payment_receipts(platform,holder);

-- Only authenticated notifications enter this audit table. Store normalized
-- business references instead of signed content, HTTP headers or purchase tokens.
CREATE TABLE billing_webhook_log (
  id text PRIMARY KEY,
  gateway text NOT NULL CHECK (gateway IN ('STRIPE','APPLE','GOOGLE')),
  event_id text NOT NULL,
  kind text NOT NULL,
  gateway_txn text NOT NULL DEFAULT '',
  request_id text NOT NULL,
  status text NOT NULL CHECK(status IN ('RECEIVED','PROCESSING','PROCESSED','FAILED')),
  attempts integer NOT NULL DEFAULT 1,
  payload jsonb NOT NULL DEFAULT '{}',
  error jsonb,
  received_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  processed_at timestamptz,
  UNIQUE(gateway,event_id)
);
CREATE INDEX ON billing_webhook_log(gateway,gateway_txn);
CREATE INDEX ON billing_webhook_log(status,updated_at DESC);
CREATE INDEX ON billing_webhook_log((payload->>'paymentId'));
CREATE INDEX ON billing_webhook_log((payload->>'orderId'));
