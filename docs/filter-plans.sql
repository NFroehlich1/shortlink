-- Run with psql on a disposable PostgreSQL 17 database. No application tables are read.
\set ON_ERROR_STOP on
BEGIN;
CREATE TEMP TABLE sample_links (
    owner_id uuid, code text COLLATE "C" PRIMARY KEY, created_at timestamptz,
    target_url text, title text, expires_at timestamptz, deleted_at timestamptz
) ON COMMIT DROP;

-- Each owner has 100k links. Owner 4 has just 30 matches, all at the oldest end.
INSERT INTO sample_links
SELECT ('00000000-0000-4000-8000-' || lpad(owner::text, 12, '0'))::uuid,
       owner::text || lpad(n::text, 7, '0'), now() - n * interval '1 minute',
       'https://example.org/' || n, NULL,
       CASE WHEN owner = 2 THEN now() - interval '1 second'
            WHEN owner = 3 OR (owner = 4 AND n > 99970) THEN now() + interval '1 hour' END,
       NULL
FROM generate_series(1, 4) owner CROSS JOIN generate_series(1, 100000) n;

CREATE INDEX sample_created ON sample_links (owner_id, created_at DESC, code DESC);
ANALYZE sample_links;
-- The inner query of findRecentLinks on page one. The extra row establishes the next cursor.
PREPARE first_page(uuid) AS
SELECT code, target_url, created_at, expires_at, title FROM sample_links
WHERE owner_id = $1 AND deleted_at IS NULL AND expires_at > statement_timestamp()
  AND expires_at <= statement_timestamp() + interval '168 hours'
ORDER BY created_at DESC, code DESC LIMIT 21;

-- Keep parameter-specific plans comparable. Discard the first run per owner and index set.
SET LOCAL plan_cache_mode = force_custom_plan;
CREATE TEMP VIEW samples AS
SELECT owner, trial, format(
    'EXPLAIN (ANALYZE, BUFFERS, TIMING OFF) EXECUTE first_page(%L)',
    '00000000-0000-4000-8000-' || lpad(owner::text, 12, '0')
) AS command
FROM generate_series(1, 4) owner CROSS JOIN generate_series(1, 4) trial;

\echo Creation index only
SELECT command FROM samples ORDER BY owner, trial \gexec
CREATE INDEX sample_expiry ON sample_links (owner_id, expires_at)
    WHERE deleted_at IS NULL AND expires_at IS NOT NULL;
\echo Creation and expiry indexes
SELECT command FROM samples ORDER BY owner, trial \gexec
DEALLOCATE first_page;
\echo Materialize all matches before ordering
PREPARE first_page(uuid) AS
WITH due AS MATERIALIZED (
    SELECT code, target_url, created_at, expires_at, title FROM sample_links
    WHERE owner_id = $1 AND deleted_at IS NULL AND expires_at > statement_timestamp()
      AND expires_at <= statement_timestamp() + interval '168 hours'
)
SELECT * FROM due ORDER BY created_at DESC, code DESC LIMIT 21;
SELECT command FROM samples ORDER BY owner, trial \gexec
DEALLOCATE first_page;
ROLLBACK;
