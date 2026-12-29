-- Provision the role separately for a verified identity using the database operator account.
ALTER TABLE public.users ADD COLUMN role TEXT NOT NULL DEFAULT 'USER'
    CONSTRAINT users_role CHECK (role IN ('USER', 'ADMIN') AND
        (role <> 'ADMIN' OR (google_sub IS NOT NULL AND google_sub <> '' AND last_login_at IS NOT NULL)));

GRANT SELECT (role) ON public.users TO shortener_app;
