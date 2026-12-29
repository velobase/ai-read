BEGIN;

CREATE TABLE public.appsflyer_settings (
    platform text PRIMARY KEY CHECK (platform IN ('ios', 'android')),
    enabled boolean NOT NULL DEFAULT false,
    events text[] NOT NULL,
    activation_turns integer NOT NULL DEFAULT 2 CHECK (activation_turns > 0),
    att_prompt_trigger text NOT NULL DEFAULT 'first_open'
        CHECK (att_prompt_trigger IN ('first_open', 'after_first_turn')),
    deep_link_map jsonb NOT NULL DEFAULT '{}' CHECK (jsonb_typeof(deep_link_map) = 'object'),
    debug_installations uuid[] NOT NULL DEFAULT '{}',
    encrypted_dev_key text,
    encrypted_s2s_key text,
    version integer NOT NULL DEFAULT 1 CHECK (version > 0),
    updated_by text,
    updated_at timestamptz NOT NULL DEFAULT now(),
    CHECK (NOT enabled OR encrypted_dev_key IS NOT NULL)
);

INSERT INTO public.appsflyer_settings (platform, events)
SELECT platform, ARRAY[
    'af_content_view', 'story_start', 'first_interaction', 'paywall_view', 'af_initiated_checkout',
    'af_complete_registration', 'UserActivated', 'af_spent_credits',
    'af_purchase', 'af_subscribe', 'subscription_renewal', 'af_refund'
] FROM (VALUES ('ios'), ('android')) AS platforms(platform);

DO $$
BEGIN
    IF current_database() = 'leafread' AND to_regrole('leafread_app') IS NOT NULL THEN
        GRANT SELECT, UPDATE ON public.appsflyer_settings TO leafread_app;
    END IF;
END;
$$;

COMMIT;
