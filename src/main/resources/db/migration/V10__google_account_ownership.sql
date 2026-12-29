-- Keep previously linked accounts, their roles and all historical link ownership intact.
-- The reserved, unlinked V3 owner cannot be claimed through sign-in.
ALTER TABLE public.users ALTER COLUMN id SET DEFAULT gen_random_uuid();
ALTER TABLE public.users ADD CONSTRAINT valid_google_identity CHECK (
    google_sub IS NULL OR (btrim(google_sub) <> '' AND btrim(email) <> '')
);
REVOKE UPDATE (google_sub) ON public.users FROM shortener_app;
GRANT INSERT (google_sub, email, last_login_at) ON public.users TO shortener_app;

-- Every writer must supply the authenticated owner. V8 provenance is historical only.
ALTER TABLE public.short_links ALTER COLUMN owner_id DROP DEFAULT;
REVOKE SELECT, INSERT (created_with_key) ON public.short_links FROM shortener_app;
GRANT SELECT (code, target_url, created_at, owner_id, expires_at, deleted_at, title)
    ON public.short_links TO shortener_app;
GRANT INSERT (owner_id) ON public.short_links TO shortener_app;
