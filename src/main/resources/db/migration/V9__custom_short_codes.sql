-- Keep the case-sensitive primary key, including codes reserved by deleted links.
ALTER TABLE public.short_links
    DROP CONSTRAINT short_links_code_format,
    ADD CONSTRAINT short_links_code_format CHECK (
        code ~ '^[A-Za-z0-9]([A-Za-z0-9_-]{0,62}[A-Za-z0-9])?$'
    );
