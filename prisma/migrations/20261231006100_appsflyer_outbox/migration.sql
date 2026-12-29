BEGIN;

ALTER TABLE public.device_installation
    ADD COLUMN appsflyer_uid text,
    ADD COLUMN att_status text,
    ADD COLUMN attribution jsonb NOT NULL DEFAULT '{}',
    ADD COLUMN appsflyer_version integer,
    ADD COLUMN appsflyer_updated_at timestamptz,
    ADD CONSTRAINT installation_att_status CHECK (
        att_status IS NULL OR
        (platform='ios' AND att_status IN ('authorized','denied','restricted','notDetermined')) OR
        (platform='android' AND att_status='notApplicable')
    ),
    ADD CONSTRAINT installation_appsflyer_consent CHECK (
        appsflyer_uid IS NULL OR (att_status IS NOT NULL AND att_status IN ('authorized','notApplicable'))
    );

-- Guest owners use the existing guest:SHA256 identifier, not a raw token.
-- Authenticated bindings additionally require a live session and cascade on logout.
CREATE TABLE public.appsflyer_device (
    user_id text NOT NULL,
    account_id text REFERENCES public."User"(id) ON DELETE CASCADE,
    platform text NOT NULL REFERENCES public.appsflyer_settings(platform),
    session_id text REFERENCES public."Session"(id) ON DELETE CASCADE,
    installation_id uuid PRIMARY KEY REFERENCES public.device_installation(installation_id) ON DELETE CASCADE,
    binding_id uuid NOT NULL DEFAULT gen_random_uuid(),
    version integer NOT NULL,
    signed_in_at timestamp(3),
    bound_at timestamptz NOT NULL DEFAULT now(),
    CHECK ((session_id IS NULL AND account_id IS NULL AND user_id ~ '^guest:[0-9a-f]{64}$')
        OR (session_id IS NOT NULL AND account_id IS NOT NULL AND account_id=user_id))
);
CREATE INDEX appsflyer_device_session_idx ON public.appsflyer_device(session_id);
CREATE INDEX appsflyer_device_user_idx ON public.appsflyer_device(user_id,platform);
CREATE INDEX appsflyer_device_account_idx ON public.appsflyer_device(account_id);

-- One definition for enrollment, lease acquisition and the final pre-send check.
-- A copied or stale UID by itself can never authorize a postback.
CREATE VIEW public.appsflyer_eligible_device AS
SELECT d.user_id,d.platform,d.installation_id,d.version,d.binding_id,d.bound_at,
       i.appsflyer_uid AS uid,i.os_version,i.appsflyer_updated_at AS updated_at
FROM public.appsflyer_device d
JOIN public.device_installation i ON i.installation_id=d.installation_id
  AND i.platform=d.platform AND i.appsflyer_version=d.version
JOIN public.appsflyer_settings c ON c.platform=d.platform AND c.version=d.version
LEFT JOIN public."Session" s ON s.id=d.session_id AND s."userId"=d.account_id
LEFT JOIN public."User" u ON u.id=d.account_id
WHERE c.enabled AND i.appsflyer_uid IS NOT NULL
  AND ((i.platform='ios' AND i.att_status='authorized') OR
       (i.platform='android' AND i.att_status='notApplicable'))
  AND ((d.account_id IS NULL AND i.appsflyer_updated_at>now()-interval '30 days')
    OR (s.expires>now() AT TIME ZONE 'UTC' AND s.kind='mobile' AND NOT u."isAdmin"
      AND lower(u.email) NOT IN ('apple-review@leafread.ai','google-review@leafread.ai')));

-- Event IDs are stable business keys. Drop payloads after delivery or expiry
-- but retain the deduplication key until the account is deleted.
CREATE TABLE public.appsflyer_outbox (
    user_id text NOT NULL,
    account_id text REFERENCES public."User"(id) ON DELETE CASCADE,
    event_id text NOT NULL,
    event_name text NOT NULL,
    platform text NOT NULL REFERENCES public.appsflyer_settings(platform),
    version integer NOT NULL,
    installation_id uuid NOT NULL,
    binding_id uuid,
    occurred_at timestamptz NOT NULL,
    payload jsonb,
    state text NOT NULL DEFAULT 'pending' CHECK (state IN ('pending','accepted','rejected','cancelled')),
    attempts integer NOT NULL DEFAULT 0,
    next_attempt_at timestamptz NOT NULL DEFAULT now(),
    CHECK ((account_id IS NULL AND user_id ~ '^guest:[0-9a-f]{64}$')
        OR (account_id IS NOT NULL AND account_id=user_id)),
    PRIMARY KEY (user_id, event_id)
);
CREATE INDEX appsflyer_pending_idx ON public.appsflyer_outbox(next_attempt_at) WHERE state='pending';
CREATE INDEX appsflyer_pending_install_idx ON public.appsflyer_outbox(installation_id) WHERE state='pending';
CREATE INDEX appsflyer_outbox_account_idx ON public.appsflyer_outbox(account_id);
CREATE INDEX appsflyer_outbox_guest_idx ON public.appsflyer_outbox(occurred_at) WHERE account_id IS NULL;

DO $$
BEGIN
    IF current_database() = 'leafread' AND to_regrole('leafread_app') IS NOT NULL THEN
        GRANT SELECT, INSERT, UPDATE, DELETE ON public.appsflyer_device, public.appsflyer_outbox TO leafread_app;
        GRANT SELECT ON public.appsflyer_eligible_device TO leafread_app;
    END IF;
END;
$$;

COMMIT;
