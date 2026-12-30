-- migrate:up
-- ISS-3462: 'refine' covered several actions on the results page; each now has its own value.
-- 'refine' stays for older rows and for several changes at once.
-- sort is the order a v1 search asked Norse-API for; NULL on v2 and on older rows.
-- Run it before deploying the Norse-API and the writer that send the new values: the database
-- refuses a whole batch for one value it does not know, and inserts fail without the column.
-- Both statements reach every partition. The new CHECK reads the existing rows once.
-- lock_timeout: waiting behind a long report would hold up the writer's inserts; run it again.
SET LOCAL lock_timeout = '5s';
ALTER TABLE analytics.search_events
  DROP CONSTRAINT search_events_refinement_type_check,
  ADD CONSTRAINT search_events_refinement_type_check CHECK (refinement_type IN (
    'next_page', 'refine', 'widened_distance', 'answered_questions',
    'filter_changed', 'sort_changed', 'age_changed', 'narrowed_distance', 'area_changed'));
ALTER TABLE analytics.search_events ADD COLUMN sort text;

-- migrate:down
-- Roll back in this order: Norse (an older Norse-API refuses its cache hits with sort), Norse-API,
-- then the writer once the queue is empty (a waiting job with a new value fails afterwards), then this.
-- The new values become 'refine', as they were before.
SET LOCAL lock_timeout = '5s';
ALTER TABLE analytics.search_events DROP COLUMN sort;
UPDATE analytics.search_events SET refinement_type = 'refine'
  WHERE refinement_type IN ('filter_changed', 'sort_changed', 'age_changed', 'narrowed_distance', 'area_changed');
ALTER TABLE analytics.search_events
  DROP CONSTRAINT search_events_refinement_type_check,
  ADD CONSTRAINT search_events_refinement_type_check CHECK (refinement_type IN (
    'next_page', 'refine', 'widened_distance', 'answered_questions'));
