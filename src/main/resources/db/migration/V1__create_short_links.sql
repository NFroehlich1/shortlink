CREATE TABLE short_links (
    code TEXT COLLATE "C" PRIMARY KEY,
    target_url TEXT NOT NULL,
    created_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT short_links_code_format CHECK (code ~ '^[A-Za-z0-9]{8}$'),
    CONSTRAINT short_links_target_not_empty CHECK (btrim(target_url) <> '')
);
