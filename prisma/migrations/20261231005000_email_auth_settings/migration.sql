BEGIN;

CREATE TABLE public.email_auth_settings (
    id integer PRIMARY KEY DEFAULT 1 CHECK (id = 1),
    login_enabled boolean NOT NULL DEFAULT false,
    binding_enabled boolean NOT NULL DEFAULT false,
    version integer NOT NULL DEFAULT 1 CHECK (version > 0),
    updated_by text,
    updated_at timestamptz NOT NULL DEFAULT now()
);
INSERT INTO public.email_auth_settings DEFAULT VALUES;

-- Retire issued codes without losing the rolling send quotas or touching sessions.
UPDATE public.email_challenge SET digest = NULL WHERE digest IS NOT NULL;

DO $$
BEGIN
    IF current_database() = 'leafread' AND to_regrole('leafread_app') IS NOT NULL THEN
        GRANT SELECT, UPDATE ON public.email_auth_settings TO leafread_app;
    END IF;
END;
$$;

COMMIT;
