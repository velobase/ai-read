BEGIN;

-- Keep existing addresses intact, including any that differ only by case.
-- Login rejects ambiguous matches. All new claims serialize on the normalized address.
CREATE INDEX user_normalized_email ON public."User" (lower(btrim(email)));
CREATE UNIQUE INDEX account_one_email_per_user ON public."Account" ("userId") WHERE provider = 'email';

CREATE TABLE public.email_challenge (
    id uuid PRIMARY KEY,
    email text NOT NULL,
    ip_key text NOT NULL,
    digest text,
    platform text NOT NULL CHECK (platform IN ('web', 'ios', 'android')),
    session_id text,
    user_id text REFERENCES public."User"(id) ON DELETE CASCADE ON UPDATE CASCADE,
    attempts integer NOT NULL DEFAULT 0 CHECK (attempts BETWEEN 0 AND 5),
    created_at timestamptz NOT NULL,
    expires_at timestamptz NOT NULL,
    CHECK (session_id IS NULL OR user_id IS NOT NULL)
);
CREATE INDEX email_challenge_email_created_at_idx ON public.email_challenge (email, created_at);
CREATE INDEX email_challenge_ip_key_created_at_idx ON public.email_challenge (ip_key, created_at);
CREATE INDEX email_challenge_created_at_idx ON public.email_challenge (created_at);
CREATE INDEX email_challenge_user_id_idx ON public.email_challenge (user_id);

DO $$
BEGIN
    IF current_database() = 'leafread' AND to_regrole('leafread_app') IS NOT NULL THEN
        GRANT SELECT, INSERT, UPDATE, DELETE ON public.email_challenge TO leafread_app;
    END IF;
END;
$$;

COMMIT;
