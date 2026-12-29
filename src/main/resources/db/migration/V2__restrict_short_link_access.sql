REVOKE ALL ON TABLE public.short_links FROM PUBLIC, shortener_app;
GRANT SELECT, INSERT (code, target_url) ON TABLE public.short_links TO shortener_app;
REVOKE ALL ON TABLE public.flyway_schema_history FROM PUBLIC, shortener_app;
