CREATE TABLE outreach_config (
 version int PRIMARY KEY, actor text NOT NULL, reason text NOT NULL,
 created_at timestamptz NOT NULL DEFAULT now(), config jsonb NOT NULL
);
CREATE TABLE outreach_profile (
 user_id text PRIMARY KEY REFERENCES "User"(id) ON DELETE CASCADE,
 preferences jsonb NOT NULL DEFAULT '{}', locale text NOT NULL DEFAULT 'en',
 timezone text NOT NULL DEFAULT 'UTC', country text NOT NULL DEFAULT '',
 platform text, last_seen timestamptz NOT NULL DEFAULT now(), last_read timestamptz,
 last_story timestamptz, book_id text, story_id text,
 reads int NOT NULL DEFAULT 0, stories int NOT NULL DEFAULT 0,
 unsubscribe_token text NOT NULL UNIQUE DEFAULT (gen_random_uuid()::text || gen_random_uuid()::text)
);
CREATE TABLE outreach_endpoint (
 installation_id text PRIMARY KEY, user_id text NOT NULL REFERENCES "User"(id) ON DELETE CASCADE,
 session_id text REFERENCES "Session"(id) ON DELETE CASCADE,
 platform text NOT NULL, token text, native_token text, subscription jsonb,
 locale text NOT NULL, timezone text NOT NULL, updated_at timestamptz NOT NULL DEFAULT now(),
 enabled boolean NOT NULL DEFAULT true
);
CREATE UNIQUE INDEX ON outreach_endpoint (token) WHERE token IS NOT NULL AND enabled;
CREATE UNIQUE INDEX ON outreach_endpoint (native_token) WHERE native_token IS NOT NULL AND enabled;
CREATE UNIQUE INDEX ON outreach_endpoint ((subscription->>'endpoint')) WHERE subscription IS NOT NULL AND enabled;
CREATE INDEX ON outreach_endpoint(user_id,updated_at DESC);
-- Capture business facts in the same commit as the original state change. No network in triggers.
CREATE TABLE outreach_event (
 id text PRIMARY KEY DEFAULT gen_random_uuid()::text,
 user_id text REFERENCES "User"(id) ON DELETE CASCADE,
 kind text NOT NULL, target_id text NOT NULL DEFAULT '', title text NOT NULL DEFAULT '',
 amount bigint NOT NULL DEFAULT 0, created_at timestamptz NOT NULL DEFAULT now(), processed boolean NOT NULL DEFAULT false
);
CREATE INDEX ON outreach_event(created_at) WHERE NOT processed;
CREATE INDEX ON outreach_event(user_id,kind,created_at DESC);
CREATE TABLE outreach_job (
 id text PRIMARY KEY, user_id text NOT NULL REFERENCES "User"(id) ON DELETE CASCADE,
 campaign_id text NOT NULL, version int NOT NULL, context jsonb NOT NULL,
 anchor timestamptz NOT NULL, due_at timestamptz NOT NULL, state text NOT NULL DEFAULT 'pending'
);
CREATE INDEX ON outreach_job(due_at) WHERE state='pending';
CREATE INDEX ON outreach_job(user_id,campaign_id);
CREATE TABLE outreach_scan (
 id text PRIMARY KEY, version int NOT NULL, campaign_id text, cursor_id text NOT NULL DEFAULT '',
 created_at timestamptz NOT NULL DEFAULT now(), finished_at timestamptz, context jsonb NOT NULL DEFAULT '{}'
);
CREATE INDEX ON outreach_scan(created_at) WHERE finished_at IS NULL;

CREATE FUNCTION outreach_business_event() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
 account_id text; event_kind text; object_id text := ''; label text := ''; quantity bigint := 0;
BEGIN
 IF TG_TABLE_NAME='User' THEN
   account_id:=NEW.id;
   INSERT INTO outreach_profile(user_id) VALUES(account_id) ON CONFLICT DO NOTHING;
   event_kind:='register';
 ELSIF TG_TABLE_NAME='TranslationEdition' THEN
   account_id:=NEW."userId"; object_id:=NEW."bookId";
   SELECT title INTO label FROM "Book" WHERE "userId"=account_id AND id=object_id;
   event_kind:=CASE WHEN NEW.state='ready' THEN 'translation_done' ELSE 'translation_failed' END;
 ELSIF TG_TABLE_NAME='StoryRevision' THEN
   IF NEW.published THEN
     INSERT INTO outreach_event(kind,target_id,title) VALUES ('chapter', NEW."storyId", coalesce(NEW.definition->>'title',''));
   END IF;
   RETURN NEW;
 ELSE
   SELECT owner INTO account_id FROM billing_wallet WHERE id=NEW.wallet;
   IF account_id IS NULL THEN RETURN NEW; END IF;
   CASE TG_TABLE_NAME
    WHEN 'billing_purchase' THEN
      IF NEW.txn LIKE 'sandbox:%' THEN RETURN NEW; END IF;
      IF TG_OP='UPDATE' THEN event_kind:='refund';
      ELSIF NEW.period_start IS NULL THEN event_kind:='purchase';
      ELSIF EXISTS(SELECT 1 FROM billing_order WHERE id=NEW.order_id AND type='RENEWAL') THEN event_kind:='renewal';
      ELSE event_kind:='subscription'; END IF;
      quantity:=NEW.credited;
    WHEN 'billing_subscription' THEN
      IF NEW.source LIKE 'sandbox:%' THEN RETURN NEW; END IF;
      event_kind:=CASE WHEN NEW.ends<=now() THEN 'expired' WHEN NEW.renewing THEN 'resume' ELSE 'cancel' END;
    WHEN 'billing_payment' THEN
      IF coalesce(NEW.txn,NEW.source,'') LIKE 'sandbox:%' THEN RETURN NEW; END IF;
      event_kind:='payment_failed';
    WHEN 'billing_exposure' THEN event_kind:='paywall';
    WHEN 'billing_order' THEN event_kind:='checkout';
    WHEN 'billing_ledger' THEN event_kind:='reward'; quantity:=NEW.amount;
    WHEN 'billing_hold' THEN event_kind:='spent'; quantity:=NEW.charged;
   END CASE;
 END IF;
 INSERT INTO outreach_event(user_id,kind,target_id,title,amount)
 VALUES(account_id,event_kind,object_id,coalesce(label,''),quantity);
 RETURN NEW;
END $$;

INSERT INTO outreach_profile(user_id,last_seen) SELECT id,"createdAt" AT TIME ZONE 'UTC' FROM "User";
CREATE TRIGGER outreach_registered AFTER INSERT ON "User" FOR EACH ROW EXECUTE FUNCTION outreach_business_event();
CREATE TRIGGER outreach_translated AFTER UPDATE OF state ON "TranslationEdition"
 FOR EACH ROW WHEN (OLD.state IS DISTINCT FROM NEW.state AND NEW.state IN ('ready','error')) EXECUTE FUNCTION outreach_business_event();
CREATE TRIGGER outreach_published AFTER UPDATE OF published ON "StoryRevision"
 FOR EACH ROW WHEN (NOT OLD.published AND NEW.published) EXECUTE FUNCTION outreach_business_event();
CREATE TRIGGER outreach_new_story AFTER INSERT ON "StoryRevision"
 FOR EACH ROW WHEN (NEW.published) EXECUTE FUNCTION outreach_business_event();
CREATE TRIGGER outreach_purchase AFTER INSERT ON billing_purchase FOR EACH ROW EXECUTE FUNCTION outreach_business_event();
CREATE TRIGGER outreach_refund AFTER UPDATE ON billing_purchase FOR EACH ROW WHEN (NEW.refunded>OLD.refunded OR NEW.reversed>OLD.reversed) EXECUTE FUNCTION outreach_business_event();
CREATE TRIGGER outreach_membership AFTER UPDATE ON billing_subscription
 FOR EACH ROW WHEN (OLD.starts=NEW.starts AND (NEW.renewing<>OLD.renewing OR (NEW.ends<>OLD.ends AND NEW.ends<=now()))) EXECUTE FUNCTION outreach_business_event();
CREATE TRIGGER outreach_failed AFTER UPDATE ON billing_payment
 FOR EACH ROW WHEN (NEW.status='FAILED' AND OLD.status<>'FAILED') EXECUTE FUNCTION outreach_business_event();
CREATE TRIGGER outreach_checkout AFTER INSERT ON billing_order FOR EACH ROW WHEN (NEW.type='NEW_PURCHASE') EXECUTE FUNCTION outreach_business_event();
CREATE TRIGGER outreach_paywall AFTER INSERT ON billing_exposure FOR EACH ROW WHEN (NEW.kind='view') EXECUTE FUNCTION outreach_business_event();
CREATE TRIGGER outreach_reward AFTER INSERT ON billing_ledger FOR EACH ROW WHEN (NEW.kind='reward' AND NEW.amount>0) EXECUTE FUNCTION outreach_business_event();
CREATE TRIGGER outreach_spent AFTER UPDATE ON billing_hold FOR EACH ROW WHEN (NEW.state='settled' AND OLD.state<>'settled' AND NEW.charged>0) EXECUTE FUNCTION outreach_business_event();
