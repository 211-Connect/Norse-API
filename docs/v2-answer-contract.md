# v2 search: request and answer contract

The contract of `GET /v2/search`, `POST /v2/search`, `GET /v2/search/pins` and `GET /v2/needs`. The code generates the exact schema: `docs/openapi/v2-search.openapi.json` (`npm run openapi:v2-search`). That file holds a saved example answer for each case. This page says what the schema cannot: the rules behind it. Engine rules: [v2-rules-engine.md](v2-rules-engine.md). Pipeline and flags: [v2-search.md](v2-search.md).

## For any client

- **Every answer is a JSON object at the root**, an error answer too. No route answers with a root array. A chatbot builder that cannot parse a root array (Twilio) can read every answer.
- **A client branches on `kind` and `about`.** A question has no `id`.
- **A missing part is a notice, never a silent gap.** `notices[]` lists what the caller should know. A field that is `null` or `""` says "unknown", never "zero".
- **Names:** every code in the answer has its name in `need_names` (code to name, in the request `locale`). A client needs no list of its own. `GET /v2/needs` lists the 16 need areas and their needs.
- **No client limit is sent.** The API keeps no count across answers.

## Answer of `/v2/search`

| Field                                                                         | Meaning                                                                                                                                                                                                                                                                                                                                                                                                    |
| ----------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `total_items`                                                                 | Services or locations found (see `grouped_by`). Can be larger than `results`.                                                                                                                                                                                                                                                                                                                              |
| `results[]`                                                                   | One item per result: `id`, `service_name`, `organization_name`, `phone`, `url`, `email`, `schedule`, `description`, `eligibility`, `application_process`, `address`, `lat`, `lng`; optional `distance_miles`, `matched_needs` (a list of need codes), `group_key`, `folded`, `group_size`, `group_total`, `crisis_pin`. Text fields are `""` when unknown; `lat` and `lng` are `null` with no map point.   |
| `crisis_more[]`                                                               | Page 1 of a crisis search: up to 7 more crisis lines. Same item as `results[]`.                                                                                                                                                                                                                                                                                                                            |
| `understood`                                                                  | What the search read from the request: `query`, `taxonomy?`, `needs[]` (`code`, `source`, `state`, `confidence?`, `description?`), `urgency` (`value`, `source`, `state`).                                                                                                                                                                                                                                 |
| `location`                                                                    | The place searched: `name`, `source`, `lat`, `lng`, `areas[]` (`type`, `id`), `note?`. `areas` is always a list: one item for most requests, one per region for `region=a,b`, empty for `coords` or `none`.                                                                                                                                                                                                |
| `clarification.questions[]`                                                   | The questions, see below.                                                                                                                                                                                                                                                                                                                                                                                  |
| `notices[]`                                                                   | `{code, text}`; `old_parameter` adds `parameter`, `replaced_by`, `until?`. Codes: `partial_results` (always sent when part of the answer could not be read), `weak_match`, `no_nearby_results`, `need_tabs_failed`, `town_lookup_failed`, `group_size_unknown` (the other locations of a service could not be read), `old_parameter`. Notices are built per request after the cache read and never cached. |
| `need_names`                                                                  | Code to name.                                                                                                                                                                                                                                                                                                                                                                                              |
| `facets`, `need_tabs`, `pins`, `grouped_by`, `model_version`, `rules_version` | As before. `rules_version` is top-level only.                                                                                                                                                                                                                                                                                                                                                              |
| `debug`                                                                       | Search engine internals (`took`, `timed_out`, `_shards`, `max_score`, `relevance_cutoff`, per-result `hits[]` with `index`, `score`, `sort`). Only with `debug=true`.                                                                                                                                                                                                                                      |

`location.source` is one of `typed_in_query` (a place typed in the query wins over `region` or `coords`), `region`, `coords`, `none`.

## Questions

Every question has `kind`, `about`, `type`, `placement`, `stem`, `options[]`, `multi_select`, `allow_other`, `none_of_these`; the danger question also has `hotlines`. An option is `{label, parameter, value, results_count, preselected?, secondary?, description?}`. `results_count` is `null` when the server did not count, and a counted 0 stays.

The answer has no limit on the number of questions. At most 1 need question has `placement: before_results`; the others have `with_results`. Questions come in the order to show them. A question never has fewer than 2 options (a question that would is left out).

| `kind`                           | `about`                                                                 | Options                                                                                     | Order of the options                                                                                                                              |
| -------------------------------- | ----------------------------------------------------------------------- | ------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------- |
| `emergency`                      | `""`                                                                    | 3 (`urgency` `U-0`, `U-1`, `U-2`); none on the caller-`U-0` form, which only has `hotlines` | Fixed: "in danger", "safe, need help today", "safe, need help soon".                                                                              |
| `urgency_ask`, `urgency_confirm` | `""`                                                                    | 4 (`urgency` `U-1` to `U-4`)                                                                | Fixed, soonest first.                                                                                                                             |
| `start`                          | `""`                                                                    | Every eligible area (up to 16)                                                              | Model score plus count bonus, high to low. No model score: the default areas (Housing, Food, Money) first, then vocabulary order; a 0 count last. |
| `spread`                         | `""`                                                                    | Each area in play, 2 or more                                                                | Score order.                                                                                                                                      |
| `no_match`                       | `""`                                                                    | Every eligible area                                                                         | As `start`.                                                                                                                                       |
| `area`                           | the Tier 1 code                                                         | Every eligible need of the area                                                             | Score order. `secondary: true` options belong behind "Show more".                                                                                 |
| `broaden`                        | the Tier 1 code of the guessed area, or `""` for the list of every area | Every kind of the area, or every area                                                       | Score order; the guess is `preselected`.                                                                                                          |

Score order: the classifier score plus a count bonus (`0.3 x log(1 + count) / log(1 + highest count of the question)`), high to low; ties keep build order. While a danger signal is on, crisis areas come first and no option is `secondary`. Questions: the emergency question first, then questions that change the results, then the broaden questions, then by priority.

## Request

| Name                       | Meaning                                                                              |
| -------------------------- | ------------------------------------------------------------------------------------ |
| `lat`, `lng`               | The search point. Both or neither; `lat` within -90 to 90, `lng` within -180 to 180. |
| `questions`                | `all` (default) or `emergency_only`.                                                 |
| `not_needed`, `unanswered` | Need codes the person turned down or skipped.                                        |
| `crisis`                   | `yes`, `no`, `unanswered`.                                                           |
| `debug`                    | `true` adds the `debug` block.                                                       |

An unknown parameter is a `400` on every route. An error answer keeps `status`, `message`, `path`, `method`, `tenant` and adds `errors[]` of `{parameter, code, message}`.

### Old names

An old name works until a date set after the client agrees; each use adds an `old_parameter` notice and the parameter is `deprecated` in OpenAPI. Old and new together with different values is a `400`.

| Old                             | New                                         |
| ------------------------------- | ------------------------------------------- |
| `coords=lng,lat`                | `lat` and `lng`                             |
| `clarify=auto`, `clarify=never` | `questions=all`, `questions=emergency_only` |
| `passed_needs`                  | `not_needed`                                |
| `crisis=declined`               | `crisis=no`                                 |
| `area_match`                    | none (ignored)                              |

## `GET /v2/search/pins`

Each pin has `lat` and `lng`, as the pins in the answer. The old `coordinates: [lng, lat]` is gone.

## What changed against `development`

The list of breaking changes is made with `oasdiff breaking` on the two OpenAPI files. It is in the body of the PR that merges `switch-day/v2-api`. The renames in the sections above are the readable form of it.
