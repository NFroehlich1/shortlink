ALTER TABLE public.short_links
    ADD COLUMN expires_at TIMESTAMPTZ,
    ADD COLUMN deleted_at TIMESTAMPTZ,
    ALTER COLUMN target_url DROP NOT NULL,
    ADD CONSTRAINT short_links_deleted_target CHECK (
        (deleted_at IS NULL AND target_url IS NOT NULL)
        OR (deleted_at IS NOT NULL AND target_url IS NULL AND expires_at IS NULL)
    );

-- Keep the code reserved so printed QR codes can never acquire a new destination.
-- The runtime role can mark a deletion but cannot overwrite a destination.
CREATE FUNCTION public.clear_deleted_link() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
    IF NEW.deleted_at IS NOT NULL THEN
        NEW.target_url := NULL;
        NEW.expires_at := NULL;
    END IF;
    RETURN NEW;
END;
$$;

CREATE TRIGGER clear_deleted_link BEFORE UPDATE OF deleted_at ON public.short_links
    FOR EACH ROW EXECUTE FUNCTION public.clear_deleted_link();

GRANT INSERT (expires_at), UPDATE (expires_at, deleted_at) ON public.short_links TO shortener_app;
