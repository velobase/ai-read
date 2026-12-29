-- A durable inbox for native receipts that have not finished verification.
-- Client payment IDs are only lookup hints until the store proves ownership.
-- Never enqueue a secret, JWS or raw Google purchase token.
CREATE TABLE billing_store_evidence (
  id text PRIMARY KEY,
  fingerprint text NOT NULL UNIQUE,
  platform text NOT NULL CHECK (platform IN ('ios','android')),
  owner_token text REFERENCES billing_identity(account_token) ON DELETE CASCADE,
  order_id text,
  payment_id text,
  event_id text,
  proof jsonb NOT NULL,
  status text NOT NULL DEFAULT 'PENDING' CHECK(status IN ('PENDING','RESOLVED','REJECTED')),
  attempts int NOT NULL DEFAULT 0,
  received_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  FOREIGN KEY(order_id,payment_id) REFERENCES billing_payment(order_id,id) ON DELETE CASCADE
);
CREATE INDEX ON billing_store_evidence(status,updated_at);
CREATE INDEX ON billing_store_evidence(order_id,status);
CREATE INDEX ON billing_store_evidence(owner_token);
