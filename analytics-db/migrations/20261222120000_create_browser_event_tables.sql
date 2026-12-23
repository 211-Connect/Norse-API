-- migrate:up
-- Browser events (ISS-3171, milestone M2): one table per event shape, like search_events and
-- resource_fetch_events. Norse's interactions route sends them through Norse-API ingest.
-- Common to all four:
--   session_id is NOT NULL: Norse's route drops a request without the session cookie.
--   surface is always website: only Norse pages send browser events, never the widget or api.
--   client_ts is the browser's clock, only to order browser events within a session (one ingest
--   batch shares one ts), never to compare with a server event's ts; ts, set by Norse-API, is
--   what partitions and reports use.
--   locale is the page language (lower case, a script kept: es, zh-hant).
-- No daily aggregates yet: they come with the Analytics API in M3.

CREATE TABLE analytics.resource_interaction_events (
  -- header: the same in every event table
  event_id               uuid        NOT NULL,
  ts                     timestamptz NOT NULL,
  tenant_id              uuid        NOT NULL,
  session_id             text        NOT NULL,
  surface                text        NOT NULL CHECK (surface = 'website'),
  consumer_id            text,
  event_version          smallint    NOT NULL,
  -- links to other events
  search_id              uuid,
  rank                   integer     CHECK (rank >= 1),
  -- where the visitor came from
  website_id             uuid,
  user_zip               text,
  user_city              text,
  user_county            text,
  user_county_fips       text,
  user_state             text,
  -- the event itself
  event                  text        NOT NULL CHECK (event IN ('resource_viewed', 'phone_click', 'website_click',
                                       'direction_click', 'email_click', 'website_button_click',
                                       'resource_details_click', 'favorite_add_to_list')),
  client_ts              timestamptz NOT NULL,
  locale                 text        NOT NULL,
  service_at_location_id text        NOT NULL,
  entry                  text        CHECK (entry IN ('search_card', 'topic_card', 'shared', 'external', 'direct')),
  placement              text        CHECK (placement IN ('search_card', 'resource_page')),
  favorite_list_id       text,
  -- technical
  inserted_at            timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (event_id, ts),
  CHECK (rank IS NULL OR search_id IS NOT NULL),
  -- a view has an entry, a click a placement
  CHECK ((event = 'resource_viewed') = (entry IS NOT NULL)),
  CHECK ((event = 'resource_viewed') = (placement IS NULL)),
  CHECK ((event = 'favorite_add_to_list') = (favorite_list_id IS NOT NULL))
) PARTITION BY RANGE (ts);

CREATE TABLE analytics.ui_events (
  -- header: the same in every event table
  event_id               uuid        NOT NULL,
  ts                     timestamptz NOT NULL,
  tenant_id              uuid        NOT NULL,
  session_id             text        NOT NULL,
  surface                text        NOT NULL CHECK (surface = 'website'),
  consumer_id            text,
  event_version          smallint    NOT NULL,
  -- links to other events
  search_id              uuid,
  -- where the visitor came from
  website_id             uuid,
  user_zip               text,
  user_city              text,
  user_county            text,
  user_county_fips       text,
  user_state             text,
  -- the event itself
  event                  text        NOT NULL CHECK (event IN ('language_switch', 'safe_exit_click', 'sms_click',
                                       'callout_click', 'alert_click', 'highlight_click')),
  client_ts              timestamptz NOT NULL,
  locale                 text        NOT NULL,
  destination_language   text,
  callout_type           text,
  title                  text,
  -- technical
  inserted_at            timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (event_id, ts),
  CHECK ((event = 'language_switch') = (destination_language IS NOT NULL)),
  CHECK ((event = 'callout_click') = (callout_type IS NOT NULL)),
  CHECK (event IN ('alert_click', 'highlight_click') OR title IS NULL)
) PARTITION BY RANGE (ts);

CREATE TABLE analytics.search_step_events (
  -- header: the same in every event table
  event_id               uuid        NOT NULL,
  ts                     timestamptz NOT NULL,
  tenant_id              uuid        NOT NULL,
  session_id             text        NOT NULL,
  surface                text        NOT NULL CHECK (surface = 'website'),
  consumer_id            text,
  event_version          smallint    NOT NULL,
  -- links to other events: flow_id is one pass through the dialog, made when the query is
  -- sent; the search it ends in carries it too (ISS-3176). search_id only when the dialog
  -- opened over a results page
  flow_id                uuid        NOT NULL,
  search_id              uuid,
  -- where the visitor came from
  website_id             uuid,
  user_zip               text,
  user_city              text,
  user_county            text,
  user_county_fips       text,
  user_state             text,
  -- the event itself
  step                   text        NOT NULL CHECK (step IN ('options_shown', 'confirmed', 'skipped', 'dismissed',
                                       'query_edited', 'prediction_failed')),
  client_ts              timestamptz NOT NULL,
  locale                 text        NOT NULL,
  scenario               text        CHECK (scenario IN ('clarify_low_info', 'clarify_multiple_labels')),
  option_codes           text[],
  preselected_codes      text[],
  visible_options        smallint    CHECK (visible_options >= 1),
  selected_codes         text[],
  toggles                smallint    CHECK (toggles >= 0),
  seconds_to_answer      real        CHECK (seconds_to_answer >= 0),
  failure_reason         text        CHECK (failure_reason IN ('timeout', 'error')),
  -- technical
  inserted_at            timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (event_id, ts),
  CHECK ((step = 'prediction_failed') = (scenario IS NULL)),
  CHECK ((step = 'prediction_failed') = (failure_reason IS NOT NULL)),
  CHECK ((step = 'options_shown') = (option_codes IS NOT NULL)),
  CHECK ((step = 'options_shown') = (preselected_codes IS NOT NULL)),
  CHECK ((step = 'options_shown') = (visible_options IS NOT NULL)),
  CHECK ((step = 'confirmed') = (selected_codes IS NOT NULL)),
  CHECK ((step IN ('confirmed', 'skipped', 'dismissed')) = (toggles IS NOT NULL)),
  CHECK ((step IN ('confirmed', 'skipped', 'dismissed')) = (seconds_to_answer IS NOT NULL))
) PARTITION BY RANGE (ts);

CREATE TABLE analytics.visit_links (
  -- header: the same in every event table
  event_id               uuid        NOT NULL,
  ts                     timestamptz NOT NULL,
  tenant_id              uuid        NOT NULL,
  session_id             text        NOT NULL,
  surface                text        NOT NULL CHECK (surface = 'website'),
  consumer_id            text,
  event_version          smallint    NOT NULL,
  -- where the visitor came from
  website_id             uuid,
  -- the event itself: never the raw visitorId, only its HMAC (ISS-3178)
  client_ts              timestamptz NOT NULL,
  locale                 text        NOT NULL,
  visitor_hash           text        NOT NULL CHECK (visitor_hash ~ '^[0-9a-f]{64}$'),
  key_version            smallint    NOT NULL CHECK (key_version >= 1),
  is_new_visitor         boolean     NOT NULL,
  -- technical
  inserted_at            timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (event_id, ts)
) PARTITION BY RANGE (ts);

-- Indexes as on the M1 tables: tenant and time for raw queries and exports, session for
-- following a visit. visit_links also by visitor, to find the sessions of one device.
CREATE INDEX ON analytics.resource_interaction_events (tenant_id, ts);
CREATE INDEX ON analytics.resource_interaction_events (tenant_id, session_id, ts);
CREATE INDEX ON analytics.ui_events (tenant_id, ts);
CREATE INDEX ON analytics.ui_events (tenant_id, session_id, ts);
CREATE INDEX ON analytics.search_step_events (tenant_id, ts);
CREATE INDEX ON analytics.search_step_events (tenant_id, session_id, ts);
CREATE INDEX ON analytics.search_step_events (tenant_id, flow_id);
CREATE INDEX ON analytics.visit_links (tenant_id, ts);
CREATE INDEX ON analytics.visit_links (tenant_id, session_id, ts);
CREATE INDEX ON analytics.visit_links (tenant_id, visitor_hash, ts);

-- Partitions: the same 24 months as the first migration, 2026-12 to 2028-11 (UTC), and a
-- default partition.
DO $$
DECLARE
  t text;
  m date;
BEGIN
  FOREACH t IN ARRAY ARRAY['resource_interaction_events', 'ui_events', 'search_step_events', 'visit_links'] LOOP
    FOR i IN 0..23 LOOP
      m := date '2026-12-01' + make_interval(months => i);
      EXECUTE format(
        'CREATE TABLE analytics.%I PARTITION OF analytics.%I FOR VALUES FROM (%L) TO (%L)',
        t || '_' || to_char(m, 'YYYY_MM'), t,
        m::timestamp AT TIME ZONE 'UTC', (m + interval '1 month')::timestamp AT TIME ZONE 'UTC');
    END LOOP;
    EXECUTE format('CREATE TABLE analytics.%I PARTITION OF analytics.%I DEFAULT', t || '_default', t);
  END LOOP;
END $$;

-- client_ts and flow_id are added at the end (CREATE OR REPLACE VIEW may only append columns):
-- client_ts orders browser events within a session, NULL on server events; flow_id links
-- search_step to its search, NULL elsewhere until search_events gets flow_id (ISS-3176).
CREATE OR REPLACE VIEW analytics.events WITH (security_invoker = true) AS
  SELECT 'search'::text AS event, event_id, ts, tenant_id, session_id, surface, consumer_id, search_id,
    NULL::timestamptz AS client_ts, NULL::uuid AS flow_id
  FROM analytics.search_events
  UNION ALL
  SELECT 'resource_fetch', event_id, ts, tenant_id, session_id, surface, consumer_id, search_id,
    NULL::timestamptz, NULL::uuid
  FROM analytics.resource_fetch_events
  UNION ALL
  SELECT event, event_id, ts, tenant_id, session_id, surface, consumer_id, search_id, client_ts, NULL::uuid
  FROM analytics.resource_interaction_events
  UNION ALL
  SELECT event, event_id, ts, tenant_id, session_id, surface, consumer_id, search_id, client_ts, NULL::uuid
  FROM analytics.ui_events
  UNION ALL
  SELECT 'search_step', event_id, ts, tenant_id, session_id, surface, consumer_id, search_id, client_ts, flow_id
  FROM analytics.search_step_events
  UNION ALL
  SELECT 'visit_link', event_id, ts, tenant_id, session_id, surface, consumer_id, NULL::uuid, client_ts, NULL::uuid
  FROM analytics.visit_links;

-- The writer inserts into the parent tables only; the reader gets SELECT on the new tables
-- through the first migration's default privileges.
GRANT INSERT ON analytics.resource_interaction_events, analytics.ui_events, analytics.search_step_events,
  analytics.visit_links TO analytics_writer;

-- migrate:down
-- Dropped and made again: CREATE OR REPLACE VIEW cannot remove client_ts and flow_id.
DROP VIEW analytics.events;
CREATE VIEW analytics.events WITH (security_invoker = true) AS
  SELECT 'search'::text AS event, event_id, ts, tenant_id, session_id, surface, consumer_id, search_id
  FROM analytics.search_events
  UNION ALL
  SELECT 'resource_fetch', event_id, ts, tenant_id, session_id, surface, consumer_id, search_id
  FROM analytics.resource_fetch_events;
GRANT SELECT ON analytics.events TO analytics_reader;
DROP TABLE analytics.resource_interaction_events, analytics.ui_events, analytics.search_step_events,
  analytics.visit_links;
