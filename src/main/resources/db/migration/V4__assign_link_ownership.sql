-- The database supplies this owner's ID for legacy rows and creation-key inserts.
-- The runtime role cannot choose an owner or change a link's ownership.
ALTER TABLE short_links ADD COLUMN owner_id UUID NOT NULL
    DEFAULT '00000000-0000-4000-8000-000000000001' REFERENCES users(id);

CREATE INDEX short_links_owner_created_idx ON short_links (owner_id, created_at DESC, code DESC);
