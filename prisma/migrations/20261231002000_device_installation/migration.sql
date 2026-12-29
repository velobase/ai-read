BEGIN;

CREATE TABLE public.device_installation (
    installation_id uuid PRIMARY KEY,
    device_id text,
    platform text NOT NULL CHECK (platform IN ('ios', 'android', 'web')),
    device_model text,
    os_version text,
    app_version text,
    build_number text,
    country text,
    timezone text,
    first_seen_at timestamptz NOT NULL DEFAULT now(),
    last_seen_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX device_installation_device_idx ON public.device_installation (platform, device_id);

CREATE TABLE public.user_installation (
    user_id text NOT NULL REFERENCES public."User"(id) ON DELETE CASCADE ON UPDATE CASCADE,
    installation_id uuid NOT NULL REFERENCES public.device_installation(installation_id) ON DELETE CASCADE ON UPDATE CASCADE,
    first_login_at timestamptz NOT NULL,
    last_login_at timestamptz NOT NULL,
    logout_at timestamptz,
    auth_session_id text REFERENCES public."Session"(id) ON DELETE SET NULL ON UPDATE CASCADE,
    PRIMARY KEY (user_id, installation_id)
);
CREATE INDEX user_installation_installation_idx ON public.user_installation (installation_id);
CREATE INDEX user_installation_session_idx ON public.user_installation (auth_session_id);

-- Covers local logout, remote revocation and session cleanup. Revoking an older
-- session cannot sign out a newer login on the same installation.
CREATE FUNCTION public.installation_logout() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
    NEW.logout_at := clock_timestamp();
    RETURN NEW;
END;
$$;
CREATE TRIGGER installation_logout BEFORE UPDATE OF auth_session_id ON public.user_installation
    FOR EACH ROW WHEN (OLD.auth_session_id IS NOT NULL AND NEW.auth_session_id IS NULL)
    EXECUTE FUNCTION public.installation_logout();

COMMIT;
