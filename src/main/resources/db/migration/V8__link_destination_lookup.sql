-- Older rows have no reliable creation method. Keep them private to the signed-in owner.
ALTER TABLE public.short_links ADD COLUMN created_with_key BOOLEAN NOT NULL DEFAULT false;
GRANT INSERT (created_with_key) ON public.short_links TO shortener_app;

-- A full encoded destination can exceed the B-tree entry limit. Keep legacy duplicates intact.
CREATE INDEX short_links_target_idx ON public.short_links USING hash (target_url)
    WHERE deleted_at IS NULL;
