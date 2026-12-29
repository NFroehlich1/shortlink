-- Reserve the original, single-owner workspace before allowing any sign-in.
CREATE TABLE users (
    id UUID PRIMARY KEY,
    google_sub TEXT UNIQUE,
    email TEXT,
    created_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    last_login_at TIMESTAMPTZ,
    CONSTRAINT paired_identity CHECK ((google_sub IS NULL) = (email IS NULL))
);

INSERT INTO users (id) VALUES ('00000000-0000-4000-8000-000000000001');
REVOKE ALL ON users FROM PUBLIC, shortener_app;
GRANT SELECT (id, google_sub), UPDATE (google_sub, email, last_login_at) ON users TO shortener_app;
