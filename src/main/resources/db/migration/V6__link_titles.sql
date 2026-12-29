ALTER TABLE public.short_links
    ADD COLUMN title TEXT,
    ADD CONSTRAINT short_links_title_format CHECK (
        title IS NULL OR (deleted_at IS NULL AND char_length(title) BETWEEN 1 AND 80
            AND title = btrim(title) AND position('  ' in title) = 0 AND title IS NFC NORMALIZED)
    );

-- An expired link can be renewed. Only clearing the title or deleting the link releases it.
CREATE UNIQUE INDEX short_links_owner_title_uq
    ON public.short_links (owner_id, lower(title)) WHERE title IS NOT NULL;

CREATE OR REPLACE FUNCTION public.clear_deleted_link() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
    IF NEW.deleted_at IS NOT NULL THEN
        NEW.target_url := NULL;
        NEW.expires_at := NULL;
        NEW.title := NULL;
    END IF;
    RETURN NEW;
END;
$$;

GRANT INSERT (title), UPDATE (title) ON public.short_links TO shortener_app;
