-- migrate:up
-- Roles analytics_migrator, analytics_writer and analytics_reader exist already
-- (ISS-2913; locally analytics-db/local-roles.sql); migrations run as analytics_migrator.
-- Full design: https://claude.ai/artifact/3FYAoahqoxcwKdWi3kXHHr

CREATE SCHEMA analytics AUTHORIZATION analytics_migrator;
REVOKE ALL ON SCHEMA analytics FROM PUBLIC;
GRANT USAGE ON SCHEMA analytics TO analytics_writer, analytics_reader;

CREATE TABLE analytics.search_events (
  -- header: the same in every event table
  event_id               uuid        NOT NULL,
  ts                     timestamptz NOT NULL,
  tenant_id              uuid        NOT NULL,
  session_id             text,
  surface                text        NOT NULL CHECK (surface IN ('website', 'widget', 'api')),
  consumer_id            text,
  event_version          smallint    NOT NULL,
  -- links to other events
  search_id              uuid        NOT NULL CHECK (search_id = event_id),
  request_id             uuid,
  parent_request_id      uuid,
  refinement_type        text        CHECK (refinement_type IN ('next_page', 'refine', 'widened_distance', 'answered_questions')),
  results_from_search_id uuid,
  -- where the visitor came from
  widget_id              text,
  website_id             uuid,
  utm_source             text,
  referrer_host          text,
  bot_verdict            text        CHECK (bot_verdict IN ('allow', 'bot', 'challenge', 'error')),
  user_zip               text,
  user_city              text,
  user_county            text,
  user_county_fips       text,
  user_state             text,
  -- the event itself
  served_from            text        NOT NULL CHECK (served_from IN ('norse_api', 'norse_cache')),
  page                   integer     NOT NULL CHECK (page >= 1),
  result_limit           smallint    NOT NULL CHECK (result_limit BETWEEN 1 AND 300),
  api_version            text        CHECK (api_version IN ('v1', 'v2')),
  engine                 text,
  model_version          text,
  rules_version          text,
  query_type             text,
  query                  text,
  locale                 text,
  limited_locale         boolean,
  request_needs          text[],
  request_passed_needs   text[],
  request_urgency        text,
  urgency_value          text,
  urgency_source         text        CHECK (urgency_source IN ('caller', 'inferred', 'default')),
  urgency_state          text        CHECK (urgency_state IN ('use', 'ask', 'drop')),
  questions              text[],
  place_mode             text,
  place_distance         real        CHECK (place_distance >= 0),
  place_cell             text,
  place_zip              text,
  place_city             text,
  place_county           text,
  place_county_fips      text,
  place_state            text,
  filters                text[],
  result_count           integer     CHECK (result_count >= 0),
  weak_match             boolean,
  results                text[],
  cache_classify         boolean,
  cache_embedding        boolean,
  cache_answer           boolean,
  latency_ms             integer     CHECK (latency_ms >= 0),
  -- technical
  inserted_at            timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (event_id, ts),
  CONSTRAINT search_from_api CHECK (served_from <> 'norse_api' OR (
    request_id IS NOT NULL AND api_version IS NOT NULL AND locale IS NOT NULL
    AND questions IS NOT NULL AND result_count IS NOT NULL AND results IS NOT NULL
    AND results_from_search_id IS NULL)),
  CONSTRAINT search_from_cache CHECK (served_from <> 'norse_cache' OR (
    results_from_search_id IS NOT NULL AND surface <> 'api'
    AND api_version IS NOT NULL AND locale IS NOT NULL
    AND questions IS NOT NULL AND result_count IS NOT NULL AND results IS NOT NULL
    AND request_id IS NULL AND latency_ms IS NULL
    AND cache_classify IS NULL AND cache_embedding IS NULL AND cache_answer IS NULL))
) PARTITION BY RANGE (ts);

ALTER TABLE analytics.search_events ALTER COLUMN results SET COMPRESSION lz4;

CREATE TABLE analytics.search_event_needs (
  event_id   uuid        NOT NULL,
  ts         timestamptz NOT NULL,
  position   smallint    NOT NULL CHECK (position >= 1),
  tenant_id  uuid        NOT NULL,
  code       text        NOT NULL,
  state      text        NOT NULL CHECK (state IN ('use', 'ask')),
  source     text        NOT NULL CHECK (source IN ('caller', 'inferred')),
  confidence real        CHECK (confidence BETWEEN 0 AND 1),
  PRIMARY KEY (event_id, ts, position)
) PARTITION BY RANGE (ts);

CREATE TABLE analytics.resource_fetch_events (
  -- header: the same in every event table
  event_id               uuid        NOT NULL,
  ts                     timestamptz NOT NULL,
  tenant_id              uuid        NOT NULL,
  session_id             text,
  surface                text        NOT NULL CHECK (surface IN ('website', 'widget', 'api')),
  consumer_id            text,
  event_version          smallint    NOT NULL,
  -- links to other events
  request_id             uuid        NOT NULL,
  search_id              uuid,
  rank                   integer     CHECK (rank >= 1),
  -- the event itself
  service_at_location_id text        NOT NULL,
  entry                  text        CHECK (entry IN ('search_card', 'topic_card', 'deep_link')),
  outcome                text        NOT NULL CHECK (outcome IN ('found', 'not_found', 'error')),
  -- technical
  inserted_at            timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (event_id, ts),
  CHECK (rank IS NULL OR search_id IS NOT NULL)
) PARTITION BY RANGE (ts);

-- Indexes on the partitioned tables: every partition gets its own copy, and every insert updates
-- each one. Dashboard reads go to the daily aggregates, so the raw tables keep only the primary
-- keys, a tenant-and-time index for raw queries and exports, and a session index.
CREATE INDEX ON analytics.search_events (tenant_id, ts);
CREATE INDEX ON analytics.search_events (tenant_id, session_id, ts) WHERE session_id IS NOT NULL;
CREATE INDEX ON analytics.resource_fetch_events (tenant_id, ts);
CREATE INDEX ON analytics.resource_fetch_events (tenant_id, session_id, ts) WHERE session_id IS NOT NULL;

-- Partitions: 24 months, 2026-12 to 2028-11 (UTC). A later migration adds more,
-- until a scheduled job takes this over.
DO $$
DECLARE
  t text;
  m date;
BEGIN
  FOREACH t IN ARRAY ARRAY['search_events', 'search_event_needs', 'resource_fetch_events'] LOOP
    FOR i IN 0..23 LOOP
      m := date '2026-12-01' + make_interval(months => i);
      EXECUTE format(
        'CREATE TABLE analytics.%I PARTITION OF analytics.%I FOR VALUES FROM (%L) TO (%L)',
        t || '_' || to_char(m, 'YYYY_MM'), t,
        m::timestamp AT TIME ZONE 'UTC', (m + interval '1 month')::timestamp AT TIME ZONE 'UTC');
    END LOOP;
  END LOOP;
END $$;
-- A default partition catches rows outside the monthly ones. Before adding a month, move any of
-- its rows out of the default partition: CREATE TABLE ... PARTITION OF fails while they are there.
CREATE TABLE analytics.search_events_default PARTITION OF analytics.search_events DEFAULT;
CREATE TABLE analytics.search_event_needs_default PARTITION OF analytics.search_event_needs DEFAULT;
CREATE TABLE analytics.resource_fetch_events_default PARTITION OF analytics.resource_fetch_events DEFAULT;

CREATE VIEW analytics.events WITH (security_invoker = true) AS
  SELECT 'search'::text AS event, event_id, ts, tenant_id, session_id, surface, consumer_id, search_id
  FROM analytics.search_events
  UNION ALL
  SELECT 'resource_fetch', event_id, ts, tenant_id, session_id, surface, consumer_id, search_id
  FROM analytics.resource_fetch_events;

-- Privileges. The writer gets INSERT on the parent event tables only, by name: a migration
-- that adds an event table grants it there. It cannot insert into a partition directly,
-- which would skip the aggregate triggers. The reader can select every table, now and later.
GRANT INSERT ON analytics.search_events, analytics.search_event_needs, analytics.resource_fetch_events
  TO analytics_writer;
GRANT SELECT ON ALL TABLES IN SCHEMA analytics TO analytics_reader;
ALTER DEFAULT PRIVILEGES FOR ROLE analytics_migrator IN SCHEMA analytics
  GRANT SELECT ON TABLES TO analytics_reader;

-- Daily aggregates: one row per UTC day and dimension. Kept with no time limit.
-- Filled in the same transaction as the raw events by the statement triggers below.
-- Bot searches (bot_verdict = 'bot') are left out. Only page 1 is a search; later pages count as next_pages.

CREATE TABLE analytics.search_daily (
  tenant_id     uuid    NOT NULL,
  day           date    NOT NULL,
  surface       text    NOT NULL,
  widget_id     text,
  served_from   text    NOT NULL,
  searches      integer NOT NULL DEFAULT 0,
  zero_results  integer NOT NULL DEFAULT 0,
  next_pages    integer NOT NULL DEFAULT 0
);
CREATE UNIQUE INDEX search_daily_key ON analytics.search_daily
  (tenant_id, day, surface, widget_id, served_from) NULLS NOT DISTINCT;

CREATE TABLE analytics.search_daily_sessions (
  tenant_id     uuid    NOT NULL,
  day           date    NOT NULL,
  session_id    text    NOT NULL,
  searches      integer NOT NULL DEFAULT 0,
  PRIMARY KEY (tenant_id, day, session_id)
);

CREATE TABLE analytics.search_daily_queries (
  tenant_id     uuid    NOT NULL,
  day           date    NOT NULL,
  query_type    text,
  query         text    NOT NULL,
  searches      integer NOT NULL DEFAULT 0,
  zero_results  integer NOT NULL DEFAULT 0
);
-- Keyed by md5(query): a btree entry holds at most about 2.7 kB, and a query can be longer.
CREATE UNIQUE INDEX search_daily_queries_key ON analytics.search_daily_queries
  (tenant_id, day, query_type, md5(query)) NULLS NOT DISTINCT;

CREATE TABLE analytics.search_daily_places (
  tenant_id         uuid    NOT NULL,
  day               date    NOT NULL,
  place_state       text,
  place_county_fips text,
  place_county      text,
  place_zip         text,
  searches          integer NOT NULL DEFAULT 0,
  zero_results      integer NOT NULL DEFAULT 0
);
-- The county name is not in the key: one FIPS code is one county, whatever its spelling.
CREATE UNIQUE INDEX search_daily_places_key ON analytics.search_daily_places
  (tenant_id, day, place_state, place_county_fips, place_zip) NULLS NOT DISTINCT;

CREATE TABLE analytics.resource_daily_fetches (
  tenant_id              uuid    NOT NULL,
  day                    date    NOT NULL,
  service_at_location_id text    NOT NULL,
  entry                  text,
  fetches                integer NOT NULL DEFAULT 0
);
CREATE UNIQUE INDEX resource_daily_fetches_key ON analytics.resource_daily_fetches
  (tenant_id, day, service_at_location_id, entry) NULLS NOT DISTINCT;

-- Needs by area and day: one row per need code, state and source in each ZIP. tier1 is the
-- SUNE Tier 1 code (N-FOD for N-FOD-01, the code itself for a Tier 1 code), for grouping.
-- weak_matches and zero_results show where a need found little: service gaps.
CREATE TABLE analytics.search_daily_needs (
  tenant_id         uuid    NOT NULL,
  day               date    NOT NULL,
  tier1             text    NOT NULL,
  code              text    NOT NULL,
  state             text    NOT NULL,
  source            text    NOT NULL,
  place_state       text,
  place_county_fips text,
  place_zip         text,
  searches          integer NOT NULL DEFAULT 0,
  zero_results      integer NOT NULL DEFAULT 0,
  weak_matches      integer NOT NULL DEFAULT 0
);
CREATE UNIQUE INDEX search_daily_needs_key ON analytics.search_daily_needs
  (tenant_id, day, code, state, source, place_state, place_county_fips, place_zip) NULLS NOT DISTINCT;

-- Urgency by area and day, for searches that have one.
CREATE TABLE analytics.search_daily_urgency (
  tenant_id         uuid    NOT NULL,
  day               date    NOT NULL,
  urgency_value     text    NOT NULL,
  urgency_source    text,
  urgency_state     text,
  place_state       text,
  place_county_fips text,
  place_zip         text,
  searches          integer NOT NULL DEFAULT 0,
  zero_results      integer NOT NULL DEFAULT 0,
  weak_matches      integer NOT NULL DEFAULT 0
);
CREATE UNIQUE INDEX search_daily_urgency_key ON analytics.search_daily_urgency
  (tenant_id, day, urgency_value, urgency_source, urgency_state, place_state, place_county_fips, place_zip) NULLS NOT DISTINCT;

-- The aggregate statements, written once: run on the rows a trigger just inserted,
-- or on raw rows read back by rebuild_daily. src is a table name or a subquery.
CREATE FUNCTION analytics.daily_search_statements(src text) RETURNS text[]
LANGUAGE sql STABLE AS $f$ SELECT ARRAY[
  format($q$INSERT INTO analytics.search_daily AS d (tenant_id, day, surface, widget_id, served_from, searches, zero_results, next_pages)
    SELECT tenant_id, (ts AT TIME ZONE 'UTC')::date, surface, widget_id, served_from,
           count(*) FILTER (WHERE page = 1),
           count(*) FILTER (WHERE page = 1 AND result_count = 0),
           count(*) FILTER (WHERE page > 1)
    FROM %s s WHERE bot_verdict IS DISTINCT FROM 'bot'
    GROUP BY 1, 2, 3, 4, 5 ORDER BY 1, 2, 3, 4, 5
    ON CONFLICT (tenant_id, day, surface, widget_id, served_from) DO UPDATE SET
      searches = d.searches + EXCLUDED.searches,
      zero_results = d.zero_results + EXCLUDED.zero_results,
      next_pages = d.next_pages + EXCLUDED.next_pages$q$, src),
  format($q$INSERT INTO analytics.search_daily_sessions AS d (tenant_id, day, session_id, searches)
    SELECT tenant_id, (ts AT TIME ZONE 'UTC')::date, session_id, count(*)
    FROM %s s WHERE page = 1 AND session_id IS NOT NULL AND bot_verdict IS DISTINCT FROM 'bot'
    GROUP BY 1, 2, 3 ORDER BY 1, 2, 3
    ON CONFLICT (tenant_id, day, session_id) DO UPDATE SET searches = d.searches + EXCLUDED.searches$q$, src),
  format($q$INSERT INTO analytics.search_daily_queries AS d (tenant_id, day, query_type, query, searches, zero_results)
    SELECT tenant_id, (ts AT TIME ZONE 'UTC')::date, query_type, query,
           count(*), count(*) FILTER (WHERE result_count = 0)
    FROM %s s WHERE page = 1 AND query IS NOT NULL AND bot_verdict IS DISTINCT FROM 'bot'
    GROUP BY 1, 2, 3, 4 ORDER BY 1, 2, 3, 4
    ON CONFLICT (tenant_id, day, query_type, md5(query)) DO UPDATE SET
      searches = d.searches + EXCLUDED.searches,
      zero_results = d.zero_results + EXCLUDED.zero_results$q$, src),
  format($q$INSERT INTO analytics.search_daily_places AS d (tenant_id, day, place_state, place_county_fips, place_county, place_zip, searches, zero_results)
    SELECT tenant_id, (ts AT TIME ZONE 'UTC')::date, place_state, place_county_fips, max(place_county), place_zip,
           count(*), count(*) FILTER (WHERE result_count = 0)
    FROM %s s WHERE page = 1 AND bot_verdict IS DISTINCT FROM 'bot'
    GROUP BY 1, 2, 3, 4, 6 ORDER BY 1, 2, 3, 4, 6
    ON CONFLICT (tenant_id, day, place_state, place_county_fips, place_zip) DO UPDATE SET
      place_county = greatest(EXCLUDED.place_county, d.place_county),
      searches = d.searches + EXCLUDED.searches,
      zero_results = d.zero_results + EXCLUDED.zero_results$q$, src),
  format($q$INSERT INTO analytics.search_daily_urgency AS d (tenant_id, day, urgency_value, urgency_source, urgency_state, place_state, place_county_fips, place_zip, searches, zero_results, weak_matches)
    SELECT tenant_id, (ts AT TIME ZONE 'UTC')::date, urgency_value, urgency_source, urgency_state, place_state, place_county_fips, place_zip,
           count(*), count(*) FILTER (WHERE result_count = 0), count(*) FILTER (WHERE weak_match)
    FROM %s s WHERE page = 1 AND urgency_value IS NOT NULL AND bot_verdict IS DISTINCT FROM 'bot'
    GROUP BY 1, 2, 3, 4, 5, 6, 7, 8 ORDER BY 1, 2, 3, 4, 5, 6, 7, 8
    ON CONFLICT (tenant_id, day, urgency_value, urgency_source, urgency_state, place_state, place_county_fips, place_zip) DO UPDATE SET
      searches = d.searches + EXCLUDED.searches,
      zero_results = d.zero_results + EXCLUDED.zero_results,
      weak_matches = d.weak_matches + EXCLUDED.weak_matches$q$, src)
] $f$;

-- Needs rows carry no page, bot verdict, place or result count: they are read from their
-- search, which the writer inserts first in the same transaction (a primary-key lookup).
CREATE FUNCTION analytics.daily_need_statements(src text) RETURNS text[]
LANGUAGE sql STABLE AS $f$ SELECT ARRAY[
  format($q$INSERT INTO analytics.search_daily_needs AS d (tenant_id, day, tier1, code, state, source, place_state, place_county_fips, place_zip, searches, zero_results, weak_matches)
    SELECT n.tenant_id, (n.ts AT TIME ZONE 'UTC')::date, coalesce(substring(n.code from '^(N-[A-Z]{3})'), n.code), n.code, n.state, n.source,
           s.place_state, s.place_county_fips, s.place_zip,
           count(DISTINCT n.event_id), count(DISTINCT n.event_id) FILTER (WHERE s.result_count = 0),
           count(DISTINCT n.event_id) FILTER (WHERE s.weak_match)
    FROM %s n
    JOIN analytics.search_events s ON s.event_id = n.event_id AND s.ts = n.ts AND s.tenant_id = n.tenant_id
    WHERE s.page = 1 AND s.bot_verdict IS DISTINCT FROM 'bot'
    GROUP BY 1, 2, 3, 4, 5, 6, 7, 8, 9 ORDER BY 1, 2, 4, 5, 6, 7, 8, 9
    ON CONFLICT (tenant_id, day, code, state, source, place_state, place_county_fips, place_zip) DO UPDATE SET
      searches = d.searches + EXCLUDED.searches,
      zero_results = d.zero_results + EXCLUDED.zero_results,
      weak_matches = d.weak_matches + EXCLUDED.weak_matches$q$, src)
] $f$;

CREATE FUNCTION analytics.daily_fetch_statements(src text) RETURNS text[]
LANGUAGE sql STABLE AS $f$ SELECT ARRAY[
  format($q$INSERT INTO analytics.resource_daily_fetches AS d (tenant_id, day, service_at_location_id, entry, fetches)
    SELECT tenant_id, (ts AT TIME ZONE 'UTC')::date, service_at_location_id, entry, count(*)
    FROM %s s WHERE outcome = 'found'
    GROUP BY 1, 2, 3, 4 ORDER BY 1, 2, 3, 4
    ON CONFLICT (tenant_id, day, service_at_location_id, entry) DO UPDATE SET
      fetches = d.fetches + EXCLUDED.fetches$q$, src)
] $f$;

-- Statement triggers see only the rows the INSERT really added: a duplicate skipped by
-- ON CONFLICT DO NOTHING is not in new_rows, so a retried batch changes no count.
-- SECURITY DEFINER: the writer itself has no rights on the aggregate tables.
CREATE FUNCTION analytics.add_searches_to_daily() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
DECLARE q text;
BEGIN
  FOREACH q IN ARRAY analytics.daily_search_statements('new_rows') LOOP EXECUTE q; END LOOP;
  RETURN NULL;
END $$;

CREATE FUNCTION analytics.add_needs_to_daily() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
DECLARE q text;
BEGIN
  FOREACH q IN ARRAY analytics.daily_need_statements('new_rows') LOOP EXECUTE q; END LOOP;
  RETURN NULL;
END $$;

CREATE FUNCTION analytics.add_fetches_to_daily() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
DECLARE q text;
BEGIN
  FOREACH q IN ARRAY analytics.daily_fetch_statements('new_rows') LOOP EXECUTE q; END LOOP;
  RETURN NULL;
END $$;

CREATE TRIGGER search_events_daily AFTER INSERT ON analytics.search_events
  REFERENCING NEW TABLE AS new_rows FOR EACH STATEMENT EXECUTE FUNCTION analytics.add_searches_to_daily();
CREATE TRIGGER search_event_needs_daily AFTER INSERT ON analytics.search_event_needs
  REFERENCING NEW TABLE AS new_rows FOR EACH STATEMENT EXECUTE FUNCTION analytics.add_needs_to_daily();
CREATE TRIGGER resource_fetch_events_daily AFTER INSERT ON analytics.resource_fetch_events
  REFERENCING NEW TABLE AS new_rows FOR EACH STATEMENT EXECUTE FUNCTION analytics.add_fetches_to_daily();

REVOKE EXECUTE ON FUNCTION analytics.add_searches_to_daily(), analytics.add_needs_to_daily(),
  analytics.add_fetches_to_daily() FROM PUBLIC;

-- Recounts whole UTC days from the raw events, e.g. after a fix or a changed definition.
-- Refuses days older than the oldest monthly partition: their raw events are gone and
-- the aggregates are the only copy. Locks the raw tables in the writer's order
-- (searches, needs, resource fetches) and holds off the writer while it runs.
CREATE FUNCTION analytics.rebuild_daily(from_day date, to_day date) RETURNS void
LANGUAGE plpgsql AS $$
DECLARE
  q text;
  oldest date;
  range text := format('ts >= %L AND ts < %L',
    from_day::timestamp AT TIME ZONE 'UTC', (to_day + 1)::timestamp AT TIME ZONE 'UTC');
BEGIN
  IF from_day > to_day THEN
    RAISE EXCEPTION 'from_day % is after to_day %', from_day, to_day;
  END IF;
  SELECT min(to_date(right(c.relname, 7), 'YYYY_MM')) INTO oldest
  FROM pg_inherits i JOIN pg_class c ON c.oid = i.inhrelid
  WHERE i.inhparent = 'analytics.search_events'::regclass AND c.relname ~ '_\d{4}_\d{2}$';
  IF oldest IS NULL OR from_day < oldest THEN
    RAISE EXCEPTION 'raw events before % are gone; rebuilding % would delete aggregates for good', oldest, from_day;
  END IF;
  LOCK TABLE analytics.search_events IN SHARE MODE;
  LOCK TABLE analytics.search_event_needs IN SHARE MODE;
  LOCK TABLE analytics.resource_fetch_events IN SHARE MODE;
  DELETE FROM analytics.search_daily WHERE day BETWEEN from_day AND to_day;
  DELETE FROM analytics.search_daily_sessions WHERE day BETWEEN from_day AND to_day;
  DELETE FROM analytics.search_daily_queries WHERE day BETWEEN from_day AND to_day;
  DELETE FROM analytics.search_daily_places WHERE day BETWEEN from_day AND to_day;
  DELETE FROM analytics.search_daily_needs WHERE day BETWEEN from_day AND to_day;
  DELETE FROM analytics.search_daily_urgency WHERE day BETWEEN from_day AND to_day;
  DELETE FROM analytics.resource_daily_fetches WHERE day BETWEEN from_day AND to_day;
  FOREACH q IN ARRAY analytics.daily_search_statements(
    format('(SELECT * FROM analytics.search_events WHERE %s)', range)) LOOP EXECUTE q; END LOOP;
  FOREACH q IN ARRAY analytics.daily_need_statements(
    format('(SELECT * FROM analytics.search_event_needs WHERE %s)', range)) LOOP EXECUTE q; END LOOP;
  FOREACH q IN ARRAY analytics.daily_fetch_statements(
    format('(SELECT * FROM analytics.resource_fetch_events WHERE %s)', range)) LOOP EXECUTE q; END LOOP;
END $$;
REVOKE EXECUTE ON FUNCTION analytics.rebuild_daily(date, date), analytics.daily_search_statements(text),
  analytics.daily_need_statements(text), analytics.daily_fetch_statements(text) FROM PUBLIC;

-- migrate:down
DROP SCHEMA analytics CASCADE;
