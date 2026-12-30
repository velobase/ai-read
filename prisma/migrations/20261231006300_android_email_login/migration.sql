BEGIN;

ALTER TABLE public.email_auth_settings
    ADD COLUMN android_login_enabled boolean NOT NULL DEFAULT false;

-- Only the production Android rollout opts in. Leave Web, iOS and linking unchanged.
UPDATE public.email_auth_settings
SET android_login_enabled = true, version = version + 1, updated_at = now(), updated_by = NULL
WHERE id = 1 AND current_database() = 'leafread';

COMMIT;
