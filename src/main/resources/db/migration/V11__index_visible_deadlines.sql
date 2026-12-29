-- Narrow an owner's expiry range without indexing permanent or deleted links.
CREATE INDEX CONCURRENTLY short_links_owner_expiry_idx ON public.short_links (owner_id, expires_at)
    WHERE deleted_at IS NULL AND expires_at IS NOT NULL;
