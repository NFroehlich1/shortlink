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
-- Mirror the inner findRecentLinks query. Bind the window and page size even
-- on page one, so the generic planner sees the same unknowns as on cursor reads.
PREPARE find_recent(uuid, bigint, text, text, uuid, int) AS
SELECT code, target_url, created_at, expires_at, title FROM sample_links
WHERE owner_id = $1 AND deleted_at IS NULL AND expires_at > statement_timestamp()
  AND expires_at <= statement_timestamp() + $2 * interval '1 hour'
  AND ($3 = '' OR (created_at, code) < (
      SELECT created_at, code FROM sample_links WHERE code = $4 AND owner_id = $5
  ))
ORDER BY created_at DESC, code DESC LIMIT $6;

-- Page two follows the twentieth matching link. Only the dense owner has a deep page.
CREATE TEMP VIEW workloads AS
SELECT owner, page, format('EXECUTE find_recent(%1$L, 168, %2$L, %2$L, %1$L, 21)',
    '00000000-0000-4000-8000-' || lpad(owner::text, 12, '0'), cursor_code) AS command
FROM (VALUES (1, 'first', ''), (2, 'first', ''), (3, 'first', ''), (4, 'first', ''),
             (3, 'second', '30000020'), (4, 'second', '40099990'), (3, 'deep', '30090000'))
     AS cases(owner, page, cursor_code);

-- Keep the full warm-up plan for inspection. Summarize 20 subsequent executions per case.
CREATE FUNCTION pg_temp.measure(command text) RETURNS jsonb LANGUAGE plpgsql AS $$
DECLARE result jsonb;
BEGIN
    EXECUTE 'EXPLAIN (ANALYZE, BUFFERS, TIMING OFF, FORMAT JSON) ' || command INTO result;
    RETURN result->0;
END $$;

CREATE TEMP VIEW measurements AS
WITH trials AS MATERIALIZED (
    SELECT owner, page, pg_temp.measure(command) AS sample
    FROM workloads CROSS JOIN generate_series(1, 20)
)
SELECT current_setting('plan_cache_mode') AS mode, owner, page,
       min((sample #>> '{Plan,Actual Rows}')::int) AS rows_returned,
       percentile_disc(0.5) WITHIN GROUP (ORDER BY (sample->>'Execution Time')::numeric) AS median_ms,
       percentile_disc(0.95) WITHIN GROUP (ORDER BY (sample->>'Execution Time')::numeric) AS p95_ms,
       max((sample #>> '{Plan,Local Hit Blocks}')::int) AS max_hits,
       max((sample #>> '{Plan,Local Read Blocks}')::int) AS max_reads
FROM trials GROUP BY owner, page ORDER BY owner, page;

CREATE TEMP VIEW warmup AS
SELECT format('EXPLAIN (ANALYZE, BUFFERS, TIMING OFF) %s', command) AS command
FROM workloads ORDER BY owner, page;

\echo Creation index only
SET LOCAL plan_cache_mode = force_custom_plan;
SELECT command FROM warmup \gexec
SELECT * FROM measurements;
SET LOCAL plan_cache_mode = force_generic_plan;
SELECT command FROM warmup \gexec
SELECT * FROM measurements;

CREATE INDEX sample_expiry ON sample_links (owner_id, expires_at)
    WHERE deleted_at IS NULL AND expires_at IS NOT NULL;
\echo Creation and expiry indexes
SET LOCAL plan_cache_mode = force_custom_plan;
SELECT command FROM warmup \gexec
SELECT * FROM measurements;
SET LOCAL plan_cache_mode = force_generic_plan;
SELECT command FROM warmup \gexec
SELECT * FROM measurements;
DEALLOCATE find_recent;
ROLLBACK;
