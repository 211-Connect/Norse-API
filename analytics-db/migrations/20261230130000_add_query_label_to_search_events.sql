-- migrate:up
-- ISS-3466: a category search stores its taxonomy code in query (BD-1800); query_label is the name the
-- visitor saw for it (Food Pantries). Only for display: count by query, the name changes with the language
-- and the page. NULL on every other search, on v2 and on older rows.
-- Run it before deploying the Norse-API and the writer that send it: inserts fail without the column.
-- Reaches every partition and reads no rows.
-- lock_timeout: waiting behind a long report would hold up the writer's inserts; run it again.
SET LOCAL lock_timeout = '5s';
ALTER TABLE analytics.search_events ADD COLUMN query_label text;

-- migrate:down
-- Roll back in this order: Norse (an older Norse-API refuses its cache hits with queryLabel), Norse-API,
-- then the writer, then this. The stored names are lost.
SET LOCAL lock_timeout = '5s';
ALTER TABLE analytics.search_events DROP COLUMN query_label;
