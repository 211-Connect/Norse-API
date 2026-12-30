-- Schema test, for a local database only. Runs in one transaction that is rolled back, so it leaves nothing behind.
-- Run as analytics_admin after the migrations:
--   psql "postgresql://analytics_admin:analytics@localhost:5433/analytics" -f analytics-db/test/schema.test.sql
-- Prints "schema test passed" or stops at the first failed check.

\set ON_ERROR_STOP on
BEGIN;

CREATE FUNCTION pg_temp.check(ok boolean, what text) RETURNS void LANGUAGE plpgsql AS $$
BEGIN
  IF ok IS NOT TRUE THEN RAISE EXCEPTION 'FAILED: %', what; END IF;
END $$;

-- Runs a statement as a role and checks that it fails with the expected SQLSTATE.
CREATE FUNCTION pg_temp.check_fails(role text, stmt text, state text, what text) RETURNS void LANGUAGE plpgsql AS $$
BEGIN
  EXECUTE format('SET LOCAL ROLE %I', role);
  BEGIN
    EXECUTE stmt;
  EXCEPTION WHEN OTHERS THEN
    RESET ROLE;
    IF SQLSTATE <> state THEN RAISE EXCEPTION 'FAILED: % (got % %)', what, SQLSTATE, SQLERRM; END IF;
    RETURN;
  END;
  RESET ROLE;
  RAISE EXCEPTION 'FAILED: % (statement succeeded)', what;
END $$;

-- One batch as the writer inserts it: searches, then needs, then resource fetches.
CREATE FUNCTION pg_temp.insert_batch() RETURNS void LANGUAGE plpgsql AS $$
BEGIN
  SET LOCAL ROLE analytics_writer;
  INSERT INTO analytics.search_events (event_id, ts, tenant_id, session_id, surface, event_version, search_id,
    request_id, served_from, page, result_limit, api_version, locale, questions, query, query_type,
    result_count, results, weak_match, urgency_value, urgency_source, urgency_state,
    place_state, place_county_fips, place_county, place_zip, bot_verdict, results_from_search_id)
  VALUES
    -- api search with needs and urgency, no results
    ('00000000-0000-7000-8000-000000000001', '2026-12-16 10:00Z', '00000000-0000-0000-0000-0000000000aa', 's1', 'website', 1,
     '00000000-0000-7000-8000-000000000001', '00000000-0000-7000-8000-000000000001', 'norse_api', 1, 25, 'v2', 'en', '{}',
     'no food', 'hybrid', 0, '{}', true, 'U-2', 'inferred', 'use', 'WA', '53077', 'Yakima County', '98901', 'allow', NULL),
    -- api search with three results
    ('00000000-0000-7000-8000-000000000002', '2026-12-16 10:05Z', '00000000-0000-0000-0000-0000000000aa', 's1', 'website', 1,
     '00000000-0000-7000-8000-000000000002', '00000000-0000-7000-8000-000000000002', 'norse_api', 1, 25, 'v1', 'en', '{}',
     'food bank', 'topic', 3, '{r1,r2,r3}', NULL, NULL, NULL, NULL, 'WA', '53077', 'Yakima', '98901', 'allow', NULL),
    -- page 2 of the same results: not a new search
    ('00000000-0000-7000-8000-000000000003', '2026-12-16 10:06Z', '00000000-0000-0000-0000-0000000000aa', 's1', 'website', 1,
     '00000000-0000-7000-8000-000000000003', '00000000-0000-7000-8000-000000000003', 'norse_api', 2, 25, 'v1', 'en', '{}',
     'food bank', 'topic', 3, '{r4}', NULL, NULL, NULL, NULL, 'WA', '53077', 'Yakima', '98901', 'allow', NULL),
    -- bot search: not counted
    ('00000000-0000-7000-8000-000000000004', '2026-12-16 10:07Z', '00000000-0000-0000-0000-0000000000aa', 'b1', 'website', 1,
     '00000000-0000-7000-8000-000000000004', '00000000-0000-7000-8000-000000000004', 'norse_api', 1, 25, 'v1', 'en', '{}',
     'food bank', 'topic', 3, '{r1}', NULL, NULL, NULL, NULL, 'WA', '53077', 'Yakima', '98901', 'bot', NULL),
    -- full search from Norse cache
    ('00000000-0000-7000-8000-000000000005', '2026-12-16 10:08Z', '00000000-0000-0000-0000-0000000000aa', 's2', 'website', 1,
     '00000000-0000-7000-8000-000000000005', NULL, 'norse_cache', 1, 25, 'v1', 'en', '{}',
     'food bank', 'topic', 3, '{r1,r2,r3}', NULL, NULL, NULL, NULL, 'WA', '53077', 'Yakima', '98901', 'allow',
     '00000000-0000-7000-8000-000000000002'),
    -- a query longer than a btree entry
    ('00000000-0000-7000-8000-000000000006', '2026-12-16 10:09Z', '00000000-0000-0000-0000-0000000000aa', 's3', 'website', 1,
     '00000000-0000-7000-8000-000000000006', '00000000-0000-7000-8000-000000000006', 'norse_api', 1, 25, 'v1', 'en', '{}',
     (SELECT string_agg(md5(i::text), '') FROM generate_series(1, 125) i), 'hybrid', 1, '{r9}', NULL, NULL, NULL, NULL,
     NULL, NULL, NULL, NULL, 'allow', NULL)
  ON CONFLICT DO NOTHING;
  INSERT INTO analytics.search_event_needs (event_id, ts, position, tenant_id, code, state, source, confidence) VALUES
    ('00000000-0000-7000-8000-000000000001', '2026-12-16 10:00Z', 1, '00000000-0000-0000-0000-0000000000aa', 'N-FOD-01', 'use', 'inferred', 0.9),
    ('00000000-0000-7000-8000-000000000001', '2026-12-16 10:00Z', 2, '00000000-0000-0000-0000-0000000000aa', 'N-HOU', 'ask', 'inferred', 0.4),
    -- a second search in the same ZIP with the same need, sent twice: counts once
    ('00000000-0000-7000-8000-000000000002', '2026-12-16 10:05Z', 1, '00000000-0000-0000-0000-0000000000aa', 'N-FOD-01', 'use', 'inferred', 0.8),
    ('00000000-0000-7000-8000-000000000002', '2026-12-16 10:05Z', 2, '00000000-0000-0000-0000-0000000000aa', 'N-FOD-01', 'use', 'inferred', 0.7),
    -- needs of a page-2 search and of a bot search: not counted
    ('00000000-0000-7000-8000-000000000003', '2026-12-16 10:06Z', 1, '00000000-0000-0000-0000-0000000000aa', 'N-FOD-02', 'use', 'inferred', 0.8),
    ('00000000-0000-7000-8000-000000000004', '2026-12-16 10:07Z', 1, '00000000-0000-0000-0000-0000000000aa', 'N-FOD-02', 'use', 'caller', NULL),
    -- a need whose tenant differs from its search's: not counted
    ('00000000-0000-7000-8000-000000000001', '2026-12-16 10:00Z', 3, '00000000-0000-0000-0000-0000000000bb', 'N-FOD-02', 'use', 'inferred', 0.5)
  ON CONFLICT DO NOTHING;
  INSERT INTO analytics.resource_fetch_events (event_id, ts, tenant_id, session_id, surface, event_version, request_id,
    search_id, rank, service_at_location_id, entry, outcome) VALUES
    ('00000000-0000-7000-8000-000000000011', '2026-12-16 10:10Z', '00000000-0000-0000-0000-0000000000aa', 's1', 'website', 1,
     '00000000-0000-7000-8000-000000000011', '00000000-0000-7000-8000-000000000002', 2, 'r2', 'search_card', 'found'),
    ('00000000-0000-7000-8000-000000000012', '2026-12-16 10:11Z', '00000000-0000-0000-0000-0000000000aa', NULL, 'website', 1,
     '00000000-0000-7000-8000-000000000012', NULL, NULL, 'r2', 'deep_link', 'found'),
    ('00000000-0000-7000-8000-000000000013', '2026-12-16 10:12Z', '00000000-0000-0000-0000-0000000000aa', NULL, 'api', 1,
     '00000000-0000-7000-8000-000000000013', NULL, NULL, 'r7', NULL, 'not_found')
  ON CONFLICT DO NOTHING;
  RESET ROLE;
END $$;

-- Every daily count for the test tenant, as one text, to compare before and after.
CREATE FUNCTION pg_temp.daily_snapshot() RETURNS text LANGUAGE sql AS $$
  SELECT concat_ws(' | ',
    (SELECT string_agg(concat_ws(',', day, surface, served_from, searches, zero_results, next_pages), ';' ORDER BY served_from)
       FROM analytics.search_daily WHERE tenant_id = '00000000-0000-0000-0000-0000000000aa'),
    (SELECT string_agg(concat_ws(',', session_id, searches), ';' ORDER BY session_id)
       FROM analytics.search_daily_sessions WHERE tenant_id = '00000000-0000-0000-0000-0000000000aa'),
    (SELECT string_agg(concat_ws(',', md5(query), searches, zero_results), ';' ORDER BY md5(query))
       FROM analytics.search_daily_queries WHERE tenant_id = '00000000-0000-0000-0000-0000000000aa'),
    (SELECT string_agg(concat_ws(',', place_zip, place_county, searches, zero_results), ';' ORDER BY place_zip)
       FROM analytics.search_daily_places WHERE tenant_id = '00000000-0000-0000-0000-0000000000aa'),
    (SELECT string_agg(concat_ws(',', tier1, code, state, source, place_state, place_county_fips, place_zip,
            searches, zero_results, weak_matches), ';' ORDER BY code, state, source)
       FROM analytics.search_daily_needs WHERE tenant_id = '00000000-0000-0000-0000-0000000000aa'),
    (SELECT string_agg(concat_ws(',', urgency_value, urgency_source, urgency_state, place_state, place_county_fips,
            place_zip, searches, zero_results, weak_matches), ';' ORDER BY urgency_value)
       FROM analytics.search_daily_urgency WHERE tenant_id = '00000000-0000-0000-0000-0000000000aa'),
    (SELECT string_agg(concat_ws(',', service_at_location_id, entry, fetches), ';' ORDER BY service_at_location_id, entry)
       FROM analytics.resource_daily_fetches WHERE tenant_id = '00000000-0000-0000-0000-0000000000aa'))
$$;

CREATE TEMP TABLE snapshots (step text PRIMARY KEY, value text);

DO $$
DECLARE t constant uuid := '00000000-0000-0000-0000-0000000000aa';
BEGIN
  -- the writer's batch is counted by the triggers
  PERFORM pg_temp.insert_batch();
  PERFORM pg_temp.check((SELECT searches = 3 AND zero_results = 1 AND next_pages = 1 FROM analytics.search_daily
    WHERE tenant_id = t AND served_from = 'norse_api'), 'api searches: page 1 only, bot left out');
  PERFORM pg_temp.check((SELECT searches = 1 FROM analytics.search_daily
    WHERE tenant_id = t AND served_from = 'norse_cache'), 'cache search counted');
  PERFORM pg_temp.check((SELECT searches = 2 FROM analytics.search_daily_queries
    WHERE tenant_id = t AND query = 'food bank'), 'query counts api and cache searches, page 1, no bots');
  PERFORM pg_temp.check((SELECT count(*) = 1 FROM analytics.search_daily_queries
    WHERE tenant_id = t AND length(query) = 4000), 'a 4000-character query is counted');
  PERFORM pg_temp.check((SELECT searches = 3 AND zero_results = 1 AND place_county IS NOT NULL FROM analytics.search_daily_places
    WHERE tenant_id = t AND place_zip = '98901'), 'one row per ZIP whatever the county spelling');
  PERFORM pg_temp.check((SELECT sum(searches) = 4 FROM analytics.search_daily_sessions
    WHERE tenant_id = t), 'sessions: page 1, no bots');
  PERFORM pg_temp.check((SELECT tier1 = 'N-FOD' AND searches = 2 AND zero_results = 1 AND weak_matches = 1
    AND place_zip = '98901' FROM analytics.search_daily_needs WHERE tenant_id = t AND code = 'N-FOD-01'),
    'need summed over two searches, once per search, with its Tier 1 code');
  PERFORM pg_temp.check((SELECT tier1 = 'N-HOU' AND state = 'ask' AND searches = 1
    FROM analytics.search_daily_needs WHERE tenant_id = t AND code = 'N-HOU'), 'a Tier 1 need is its own Tier 1');
  PERFORM pg_temp.check(NOT EXISTS (SELECT FROM analytics.search_daily_needs WHERE code = 'N-FOD-02'),
    'needs of page-2 and bot searches, and of another tenant, are left out');
  PERFORM pg_temp.check((SELECT searches = 1 FROM analytics.search_daily_urgency
    WHERE tenant_id = t AND urgency_value = 'U-2'), 'urgency counted');
  PERFORM pg_temp.check((SELECT sum(fetches) = 2 FROM analytics.resource_daily_fetches
    WHERE tenant_id = t), 'only found resources counted');
  INSERT INTO snapshots VALUES ('first', pg_temp.daily_snapshot());

  -- a retried batch changes no count
  PERFORM pg_temp.insert_batch();
  PERFORM pg_temp.check(pg_temp.daily_snapshot() = (SELECT value FROM snapshots WHERE step = 'first'),
    'retried batch leaves the aggregates unchanged');

  -- rebuild_daily recounts a broken day from the raw events and leaves other days alone
  SET LOCAL ROLE analytics_migrator;
  UPDATE analytics.search_daily SET searches = 99;
  DELETE FROM analytics.search_daily_sessions;
  DELETE FROM analytics.search_daily_queries;
  UPDATE analytics.search_daily_places SET zero_results = 99;
  DELETE FROM analytics.search_daily_needs;
  DELETE FROM analytics.search_daily_urgency;
  UPDATE analytics.resource_daily_fetches SET fetches = 99;
  INSERT INTO analytics.search_daily (tenant_id, day, surface, served_from, searches)
    VALUES (t, '2026-12-17', 'website', 'norse_api', 7);
  PERFORM analytics.rebuild_daily('2026-12-16', '2026-12-16');
  RESET ROLE;
  PERFORM pg_temp.check((SELECT searches = 7 FROM analytics.search_daily WHERE tenant_id = t AND day = '2026-12-17'),
    'rebuild_daily leaves other days alone');
  DELETE FROM analytics.search_daily WHERE tenant_id = t AND day = '2026-12-17';
  PERFORM pg_temp.check(pg_temp.daily_snapshot() = (SELECT value FROM snapshots WHERE step = 'first'),
    'rebuild_daily restores every count of the day');
END $$;

-- 42501: insufficient privilege; 23514: check violation; P0001: raised by rebuild_daily.
SELECT pg_temp.check_fails('analytics_writer',
  $$UPDATE analytics.search_events SET query = 'x'$$, '42501', 'writer cannot update events');
SELECT pg_temp.check_fails('analytics_writer',
  $$DELETE FROM analytics.search_events$$, '42501', 'writer cannot delete events');
SELECT pg_temp.check_fails('analytics_writer',
  $$TRUNCATE analytics.search_events$$, '42501', 'writer cannot truncate events');
SELECT pg_temp.check_fails('analytics_writer',
  $$SELECT count(*) FROM analytics.search_events$$, '42501', 'writer cannot read events');
SELECT pg_temp.check_fails('analytics_writer',
  $$INSERT INTO analytics.resource_fetch_events (event_id, ts, tenant_id, surface, event_version, request_id, service_at_location_id, outcome)
    VALUES ('00000000-0000-7000-8000-000000000011', '2026-12-16 10:10Z', gen_random_uuid(), 'api', 1, gen_random_uuid(), 'r1', 'found')
    ON CONFLICT (event_id, ts) DO NOTHING$$, '42501', 'writer must use a bare ON CONFLICT DO NOTHING');
SELECT pg_temp.check_fails('analytics_writer',
  $$UPDATE analytics.search_daily SET searches = 0$$, '42501', 'writer cannot change aggregates');
SELECT pg_temp.check_fails('analytics_writer',
  $$DELETE FROM analytics.search_daily_needs$$, '42501', 'writer cannot delete need aggregates');
SELECT pg_temp.check_fails('analytics_writer',
  $$SELECT analytics.daily_search_statements('x')$$, '42501', 'writer cannot call the statement builders');
SELECT pg_temp.check_fails('analytics_reader',
  $$UPDATE analytics.search_daily_urgency SET searches = 0$$, '42501', 'reader cannot change aggregates');
SELECT pg_temp.check_fails('analytics_writer',
  $$INSERT INTO analytics.search_daily (tenant_id, day, surface, served_from) VALUES (gen_random_uuid(), '2026-12-16', 'api', 'norse_api')$$,
  '42501', 'writer cannot insert aggregates');
SELECT pg_temp.check_fails('analytics_writer',
  $$INSERT INTO analytics.resource_fetch_events_2026_12 (event_id, ts, tenant_id, surface, event_version, request_id, service_at_location_id, outcome)
    VALUES (gen_random_uuid(), '2026-12-16', gen_random_uuid(), 'api', 1, gen_random_uuid(), 'r1', 'found')$$,
  '42501', 'writer cannot insert into a partition directly');
SELECT pg_temp.check_fails('analytics_writer',
  $$SELECT analytics.rebuild_daily('2026-12-16', '2026-12-16')$$, '42501', 'writer cannot run rebuild_daily');
SELECT pg_temp.check_fails('analytics_reader',
  $$INSERT INTO analytics.resource_fetch_events (event_id, ts, tenant_id, surface, event_version, request_id, service_at_location_id, outcome)
    VALUES (gen_random_uuid(), '2026-12-16', gen_random_uuid(), 'api', 1, gen_random_uuid(), 'r1', 'found')$$,
  '42501', 'reader cannot insert');
SELECT pg_temp.check_fails('analytics_writer',
  $$INSERT INTO analytics.search_events (event_id, ts, tenant_id, surface, event_version, search_id, served_from, page, result_limit, results_from_search_id)
    VALUES ('00000000-0000-7000-8000-0000000000f1', '2026-12-16', gen_random_uuid(), 'website', 1, '00000000-0000-7000-8000-0000000000f1', 'norse_cache', 1, 25, gen_random_uuid())$$,
  '23514', 'cache search without results and locale is rejected');
SELECT pg_temp.check_fails('analytics_writer',
  $$INSERT INTO analytics.search_events (event_id, ts, tenant_id, surface, event_version, search_id, request_id, served_from, page, result_limit, api_version, locale, questions, result_count, results, results_from_search_id)
    VALUES ('00000000-0000-7000-8000-0000000000f2', '2026-12-16', gen_random_uuid(), 'website', 1, '00000000-0000-7000-8000-0000000000f2', gen_random_uuid(), 'norse_api', 1, 25, 'v1', 'en', '{}', 0, '{}', gen_random_uuid())$$,
  '23514', 'api search pointing at another search is rejected');
SELECT pg_temp.check_fails('analytics_writer',
  $$INSERT INTO analytics.resource_fetch_events (event_id, ts, tenant_id, surface, event_version, request_id, service_at_location_id, entry, outcome)
    VALUES (gen_random_uuid(), '2026-12-16', gen_random_uuid(), 'website', 1, gen_random_uuid(), 'r1', 'banner', 'found')$$,
  '23514', 'unknown entry is rejected');
SELECT pg_temp.check_fails('analytics_migrator',
  $$SELECT analytics.rebuild_daily('2026-11-01', '2026-11-30')$$, 'P0001', 'rebuild_daily refuses days without raw events');

-- Refinement types and sort (ISS-3462): every type is stored, an unknown one is not.
DO $$
BEGIN
  SET LOCAL ROLE analytics_writer;
  INSERT INTO analytics.search_events (event_id, ts, tenant_id, surface, event_version, search_id, request_id, served_from,
    page, result_limit, api_version, locale, questions, result_count, results, refinement_type, sort)
  SELECT id, '2026-12-16', '00000000-0000-0000-0000-0000000000cc', 'website', 1, id, gen_random_uuid(), 'norse_api',
    1, 25, 'v1', 'en', '{}', 0, '{}', type, 'name'
  FROM (SELECT gen_random_uuid() AS id, type FROM unnest(ARRAY['next_page', 'refine', 'widened_distance', 'answered_questions',
    'filter_changed', 'sort_changed', 'age_changed', 'narrowed_distance', 'area_changed']) AS type) AS t;
  RESET ROLE;
  PERFORM pg_temp.check((SELECT count(DISTINCT refinement_type) = 9 AND bool_and(sort = 'name') FROM analytics.search_events
    WHERE tenant_id = '00000000-0000-0000-0000-0000000000cc'), 'every refinement type is stored, with the sort');
END $$;
SELECT pg_temp.check_fails('analytics_writer',
  $$INSERT INTO analytics.search_events (event_id, ts, tenant_id, surface, event_version, search_id, request_id, served_from, page, result_limit, api_version, locale, questions, result_count, results, refinement_type)
    VALUES ('00000000-0000-7000-8000-0000000000f3', '2026-12-16', gen_random_uuid(), 'website', 1, '00000000-0000-7000-8000-0000000000f3', gen_random_uuid(), 'norse_api', 1, 25, 'v1', 'en', '{}', 0, '{}', 'sort')$$,
  '23514', 'unknown refinement type is rejected');

-- The category name of a taxonomy search (ISS-3466).
DO $$
BEGIN
  SET LOCAL ROLE analytics_writer;
  INSERT INTO analytics.search_events (event_id, ts, tenant_id, surface, event_version, search_id, request_id, served_from,
    page, result_limit, api_version, locale, questions, result_count, results, query_type, query, query_label)
  VALUES ('00000000-0000-7000-8000-0000000000f4', '2026-12-16', '00000000-0000-0000-0000-0000000000cd', 'website', 1,
    '00000000-0000-7000-8000-0000000000f4', gen_random_uuid(), 'norse_api', 1, 25, 'v1', 'en', '{}', 0, '{}',
    'taxonomy', 'BD-1800', 'Food Pantries');
  RESET ROLE;
  PERFORM pg_temp.check((SELECT query = 'BD-1800' AND query_label = 'Food Pantries' FROM analytics.search_events
    WHERE tenant_id = '00000000-0000-0000-0000-0000000000cd'), 'a category search keeps its code and its name');
END $$;

-- Browser event tables (second migration): one valid row of each kind, then the checks.
DO $$
BEGIN
  SET LOCAL ROLE analytics_writer;
  INSERT INTO analytics.resource_interaction_events (event_id, ts, tenant_id, session_id, surface, event_version,
    search_id, rank, event, client_ts, locale, service_at_location_id, entry, placement, favorite_list_id)
  VALUES
    ('00000000-0000-7000-8000-000000000b01', '2026-12-16 10:20Z', '00000000-0000-0000-0000-0000000000aa', 's1', 'website', 1,
     '00000000-0000-7000-8000-000000000001', 3, 'resource_viewed', '2026-12-16 10:19:59Z', 'en', 'sal-1', 'search_card', NULL, NULL),
    ('00000000-0000-7000-8000-000000000b02', '2026-12-16 10:20Z', '00000000-0000-0000-0000-0000000000aa', 's1', 'website', 1,
     NULL, NULL, 'phone_click', '2026-12-16 10:20:01Z', 'en', 'sal-1', NULL, 'resource_page', NULL),
    ('00000000-0000-7000-8000-000000000b03', '2026-12-16 10:20Z', '00000000-0000-0000-0000-0000000000aa', 's1', 'website', 1,
     NULL, NULL, 'favorite_add_to_list', '2026-12-16 10:20:02Z', 'es', 'sal-1', NULL, 'search_card', '42');
  INSERT INTO analytics.ui_events (event_id, ts, tenant_id, session_id, surface, event_version, event, client_ts, locale,
    destination_language, callout_type, title)
  VALUES
    ('00000000-0000-7000-8000-000000000b04', '2026-12-16 10:21Z', '00000000-0000-0000-0000-0000000000aa', 's1', 'website', 1,
     'language_switch', '2026-12-16 10:21Z', 'en', 'es', NULL, NULL),
    ('00000000-0000-7000-8000-000000000b05', '2026-12-16 10:21Z', '00000000-0000-0000-0000-0000000000aa', 's1', 'website', 1,
     'alert_click', '2026-12-16 10:21Z', 'en', NULL, NULL, NULL);
  INSERT INTO analytics.search_step_events (event_id, ts, tenant_id, session_id, surface, event_version, flow_id, step, client_ts, locale,
    scenario, option_codes, preselected_codes, visible_options, selected_codes, toggles, seconds_to_answer, failure_reason)
  VALUES
    ('00000000-0000-7000-8000-000000000b06', '2026-12-16 10:22Z', '00000000-0000-0000-0000-0000000000aa', 's1', 'website', 1, gen_random_uuid(),
     'options_shown', '2026-12-16 10:22Z', 'en', 'clarify_low_info', '{N-FOD-01,N-HOU-05}', '{}', 2, NULL, NULL, NULL, NULL),
    ('00000000-0000-7000-8000-000000000b07', '2026-12-16 10:22Z', '00000000-0000-0000-0000-0000000000aa', 's1', 'website', 1, gen_random_uuid(),
     'confirmed', '2026-12-16 10:22:20Z', 'en', 'clarify_low_info', NULL, NULL, NULL, '{N-FOD-01}', 1, 20.5, NULL),
    ('00000000-0000-7000-8000-000000000b08', '2026-12-16 10:22Z', '00000000-0000-0000-0000-0000000000aa', 's1', 'website', 1, gen_random_uuid(),
     'prediction_failed', '2026-12-16 10:22Z', 'en', NULL, NULL, NULL, NULL, NULL, NULL, NULL, 'timeout');
  INSERT INTO analytics.visit_links (event_id, ts, tenant_id, session_id, surface, event_version, client_ts, locale,
    visitor_hash, key_version, is_new_visitor)
  VALUES ('00000000-0000-7000-8000-000000000b09', '2026-12-16 10:23Z', '00000000-0000-0000-0000-0000000000aa', 's1', 'website', 1,
     '2026-12-16 10:23Z', 'en', repeat('ab', 32), 1, true);
  RESET ROLE;
  PERFORM pg_temp.check((SELECT count(*) = 9 FROM analytics.events
    WHERE event_id::text LIKE '00000000-0000-7000-8000-000000000b%'), 'browser events appear in the events view');
  PERFORM pg_temp.check((SELECT event = 'favorite_add_to_list' FROM analytics.events
    WHERE event_id = '00000000-0000-7000-8000-000000000b03'), 'the view names a browser event by its event column');
  PERFORM pg_temp.check((SELECT count(*) = 3 FROM analytics.events
    WHERE event = 'search_step' AND flow_id IS NOT NULL
      AND event_id::text LIKE '00000000-0000-7000-8000-000000000b%'), 'the view carries flow_id on search_step');
  PERFORM pg_temp.check((SELECT bool_and(client_ts IS NOT NULL) FROM analytics.events
    WHERE event_id::text LIKE '00000000-0000-7000-8000-000000000b%'), 'the view carries client_ts on browser events');
  PERFORM pg_temp.check((SELECT bool_and(client_ts IS NULL AND flow_id IS NULL) FROM analytics.events
    WHERE event IN ('search', 'resource_fetch')), 'server events have no client_ts or flow_id in the view');
END $$;

-- One INSERT per rule; each breaks only that rule. 23502: not null violation.
CREATE FUNCTION pg_temp.check_interaction_fails(cols text, vals text, state text, what text) RETURNS void LANGUAGE plpgsql AS $$
BEGIN
  PERFORM pg_temp.check_fails('analytics_writer', format(
    'INSERT INTO analytics.resource_interaction_events (event_id, ts, tenant_id, session_id, surface, event_version, client_ts, locale, %s)
     VALUES (gen_random_uuid(), %L, gen_random_uuid(), %L, %L, 1, %L, %L, %s)',
    cols, '2026-12-16', 's1', 'website', '2026-12-16', 'en', vals), state, what);
END $$;
SELECT pg_temp.check_interaction_fails('event, service_at_location_id, placement', $$'phone_click', 'sal-1', 'banner'$$,
  '23514', 'unknown placement is rejected');
SELECT pg_temp.check_interaction_fails('event, service_at_location_id, placement', $$'phone_click', 'sal-1', NULL$$,
  '23514', 'a click without a placement is rejected');
SELECT pg_temp.check_interaction_fails('event, service_at_location_id, entry', $$'resource_viewed', 'sal-1', 'deep_link'$$,
  '23514', 'deep_link is not a browser entry');
SELECT pg_temp.check_interaction_fails('event, service_at_location_id', $$'resource_viewed', 'sal-1'$$,
  '23514', 'a view without an entry is rejected');
SELECT pg_temp.check_interaction_fails('event, service_at_location_id, entry, placement', $$'resource_viewed', 'sal-1', 'direct', 'resource_page'$$,
  '23514', 'a view with a placement is rejected');
SELECT pg_temp.check_interaction_fails('event, service_at_location_id, placement', $$'favorite_add_to_list', 'sal-1', 'resource_page'$$,
  '23514', 'a favourite without its list is rejected');
SELECT pg_temp.check_interaction_fails('event, service_at_location_id, placement, rank', $$'phone_click', 'sal-1', 'search_card', 2$$,
  '23514', 'a rank without a search is rejected');
SELECT pg_temp.check_interaction_fails('event, service_at_location_id, entry, search_id, rank', $$'resource_viewed', 'sal-1', 'search_card', gen_random_uuid(), 0$$,
  '23514', 'a rank below 1 is rejected');
SELECT pg_temp.check_interaction_fails('event, service_at_location_id, placement', $$'page_view', 'sal-1', 'search_card'$$,
  '23514', 'unknown interaction is rejected');
SELECT pg_temp.check_fails('analytics_writer',
  $$INSERT INTO analytics.resource_interaction_events (event_id, ts, tenant_id, surface, event_version, client_ts, locale, event, service_at_location_id, placement)
    VALUES (gen_random_uuid(), '2026-12-16', gen_random_uuid(), 'website', 1, '2026-12-16', 'en', 'phone_click', 'sal-1', 'search_card')$$,
  '23502', 'a browser event without a session is rejected');
SELECT pg_temp.check_fails('analytics_writer',
  $$INSERT INTO analytics.ui_events (event_id, ts, tenant_id, session_id, surface, event_version, client_ts, locale, event)
    VALUES (gen_random_uuid(), '2026-12-16', gen_random_uuid(), 's1', 'api', 1, '2026-12-16', 'en', 'sms_click')$$,
  '23514', 'a browser event from surface api is rejected');
SELECT pg_temp.check_fails('analytics_writer',
  $$INSERT INTO analytics.ui_events (event_id, ts, tenant_id, session_id, surface, event_version, client_ts, locale, event)
    VALUES (gen_random_uuid(), '2026-12-16', gen_random_uuid(), 's1', 'widget', 1, '2026-12-16', 'en', 'sms_click')$$,
  '23514', 'a browser event from the widget is rejected');
SELECT pg_temp.check_fails('analytics_writer',
  $$INSERT INTO analytics.ui_events (event_id, ts, tenant_id, session_id, surface, event_version, client_ts, locale, event)
    VALUES (gen_random_uuid(), '2026-12-16', gen_random_uuid(), 's1', 'website', 1, '2026-12-16', 'en', 'language_switch')$$,
  '23514', 'language_switch without a language is rejected');
SELECT pg_temp.check_fails('analytics_writer',
  $$INSERT INTO analytics.ui_events (event_id, ts, tenant_id, session_id, surface, event_version, client_ts, locale, event, title)
    VALUES (gen_random_uuid(), '2026-12-16', gen_random_uuid(), 's1', 'website', 1, '2026-12-16', 'en', 'sms_click', 'x')$$,
  '23514', 'a title on another event is rejected');
SELECT pg_temp.check_fails('analytics_writer',
  $$INSERT INTO analytics.search_step_events (event_id, ts, tenant_id, session_id, surface, event_version, flow_id, client_ts, locale, step, scenario, toggles, seconds_to_answer)
    VALUES (gen_random_uuid(), '2026-12-16', gen_random_uuid(), 's1', 'website', 1, gen_random_uuid(), '2026-12-16', 'en', 'confirmed', 'clarify_low_info', 0, 1)$$,
  '23514', 'confirmed without a selection is rejected');
SELECT pg_temp.check_fails('analytics_writer',
  $$INSERT INTO analytics.search_step_events (event_id, ts, tenant_id, session_id, surface, event_version, flow_id, client_ts, locale, step, failure_reason)
    VALUES (gen_random_uuid(), '2026-12-16', gen_random_uuid(), 's1', 'website', 1, gen_random_uuid(), '2026-12-16', 'en', 'skipped', 'timeout')$$,
  '23514', 'a step mixing another step''s fields is rejected');
SELECT pg_temp.check_fails('analytics_writer',
  $$INSERT INTO analytics.search_step_events (event_id, ts, tenant_id, session_id, surface, event_version, flow_id, client_ts, locale, step, scenario, preselected_codes, visible_options)
    VALUES (gen_random_uuid(), '2026-12-16', gen_random_uuid(), 's1', 'website', 1, gen_random_uuid(), '2026-12-16', 'en', 'options_shown', 'clarify_low_info', '{}', 2)$$,
  '23514', 'options_shown without its options is rejected');
SELECT pg_temp.check_fails('analytics_writer',
  $$INSERT INTO analytics.search_step_events (event_id, ts, tenant_id, session_id, surface, event_version, flow_id, client_ts, locale, step, scenario, seconds_to_answer)
    VALUES (gen_random_uuid(), '2026-12-16', gen_random_uuid(), 's1', 'website', 1, gen_random_uuid(), '2026-12-16', 'en', 'dismissed', 'clarify_low_info', 4)$$,
  '23514', 'dismissed without toggles is rejected');
SELECT pg_temp.check_fails('analytics_writer',
  $$INSERT INTO analytics.search_step_events (event_id, ts, tenant_id, session_id, surface, event_version, flow_id, client_ts, locale, step, scenario, failure_reason)
    VALUES (gen_random_uuid(), '2026-12-16', gen_random_uuid(), 's1', 'website', 1, gen_random_uuid(), '2026-12-16', 'en', 'prediction_failed', 'clarify_low_info', 'error')$$,
  '23514', 'prediction_failed with a scenario is rejected');
SELECT pg_temp.check_fails('analytics_writer',
  $$INSERT INTO analytics.search_step_events (event_id, ts, tenant_id, session_id, surface, event_version, client_ts, locale, step, failure_reason)
    VALUES (gen_random_uuid(), '2026-12-16', gen_random_uuid(), 's1', 'website', 1, '2026-12-16', 'en', 'prediction_failed', 'error')$$,
  '23502', 'a search_step without its flow is rejected');
SELECT pg_temp.check_fails('analytics_writer',
  $$INSERT INTO analytics.visit_links (event_id, ts, tenant_id, session_id, surface, event_version, client_ts, locale, visitor_hash, key_version, is_new_visitor)
    VALUES (gen_random_uuid(), '2026-12-16', gen_random_uuid(), 's1', 'website', 1, '2026-12-16', 'en', 'not-a-hash', 1, false)$$,
  '23514', 'a visitor hash that is not 64 hex characters is rejected');
SELECT pg_temp.check_fails('analytics_writer',
  $$DELETE FROM analytics.visit_links$$, '42501', 'writer cannot delete browser events');
SELECT pg_temp.check_fails('analytics_writer',
  $$INSERT INTO analytics.ui_events_2026_12 (event_id, ts, tenant_id, session_id, surface, event_version, client_ts, locale, event)
    VALUES (gen_random_uuid(), '2026-12-16', gen_random_uuid(), 's1', 'website', 1, '2026-12-16', 'en', 'sms_click')$$,
  '42501', 'writer cannot insert into a browser event partition directly');

DO $$
BEGIN
  SET LOCAL ROLE analytics_reader;
  PERFORM pg_temp.check((SELECT count(*) > 0 FROM analytics.events), 'reader can read the events view');
  PERFORM pg_temp.check((SELECT count(*) > 0 FROM analytics.search_daily), 'reader can read aggregates');
  PERFORM pg_temp.check((SELECT count(*) > 0 FROM analytics.visit_links), 'reader can read browser event tables');
  RESET ROLE;
  PERFORM pg_temp.check((SELECT reloptions @> '{security_invoker=true}' FROM pg_class WHERE oid = 'analytics.events'::regclass),
    'events view runs with the caller''s rights');
  PERFORM pg_temp.check((SELECT bool_and(n >= 25) AND count(*) = 7 FROM (SELECT count(*) n FROM pg_inherits i
    JOIN pg_class c ON c.oid = i.inhparent WHERE c.relnamespace = 'analytics'::regnamespace AND c.relkind = 'p'
    GROUP BY c.oid) x), 'each event table has at least 24 monthly partitions plus default');
END $$;

\echo schema test passed
ROLLBACK;
