-- One logical message per recipient. Provider calls and retries are tracked independently
-- for each installation, so a retry cannot repeat a successful channel or inbox insert.
CREATE TABLE outreach_delivery (
  id text PRIMARY KEY,
  user_id text NOT NULL REFERENCES "User"(id) ON DELETE CASCADE,
  campaign_id text NOT NULL,
  version integer NOT NULL,
  variant text NOT NULL,
  category text NOT NULL,
  channels text[] NOT NULL,
  strategy text NOT NULL CHECK (strategy IN ('all', 'fallback')),
  payload jsonb NOT NULL,
  due_at timestamptz NOT NULL,
  status text NOT NULL DEFAULT 'queued',
  created_at timestamptz NOT NULL DEFAULT now(),
  inbox_at timestamptz,
  read_at timestamptz,
  opened_at timestamptz,
  sent_at timestamptz,
  delivered_at timestamptz,
  deleted_at timestamptz,
  bounced_at timestamptz,
  complained_at timestamptz,
  clicked_at timestamptz,
  unsubscribed_at timestamptz,
  dedupe_key text NOT NULL UNIQUE,
  is_test boolean NOT NULL DEFAULT false,
  lease_token text,
  lease_until timestamptz,
  attempts integer NOT NULL DEFAULT 0,
  last_error text
);

CREATE INDEX outreach_delivery_due ON outreach_delivery(due_at, id) WHERE status = 'queued';
CREATE INDEX outreach_delivery_expiry ON outreach_delivery(lease_until) WHERE status = 'sending';
CREATE UNIQUE INDEX outreach_delivery_sending ON outreach_delivery(user_id) WHERE status = 'sending';
CREATE INDEX outreach_delivery_pending_user ON outreach_delivery(user_id, due_at, id) WHERE status = 'queued';
CREATE INDEX outreach_delivery_inbox ON outreach_delivery(user_id, inbox_at DESC, id DESC)
  WHERE inbox_at IS NOT NULL AND deleted_at IS NULL;
CREATE INDEX outreach_delivery_user_sent ON outreach_delivery(user_id, sent_at DESC);
CREATE INDEX outreach_delivery_campaign ON outreach_delivery(campaign_id, created_at DESC);
CREATE INDEX outreach_delivery_recent ON outreach_delivery(created_at DESC);

CREATE TABLE outreach_attempt (
  id text PRIMARY KEY,
  delivery_id text NOT NULL REFERENCES outreach_delivery(id) ON DELETE CASCADE,
  channel text NOT NULL,
  provider text NOT NULL,
  installation_id text NOT NULL DEFAULT '',
  recipient_digest text NOT NULL,
  status text NOT NULL DEFAULT 'sending',
  attempts integer NOT NULL DEFAULT 1,
  provider_id text,
  sent_at timestamptz,
  delivered_at timestamptz,
  receipt_at timestamptz,
  receipt_due_at timestamptz,
  receipt_attempts integer NOT NULL DEFAULT 0,
  last_error text,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE(delivery_id, channel, installation_id)
);
CREATE INDEX outreach_attempt_receipts ON outreach_attempt(receipt_due_at) WHERE receipt_due_at IS NOT NULL;
CREATE UNIQUE INDEX outreach_attempt_provider_id ON outreach_attempt(provider, provider_id) WHERE provider_id IS NOT NULL;
