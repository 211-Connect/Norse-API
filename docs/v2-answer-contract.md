# v2 search: request and answer contract

The contract of `GET /v2/search`, `POST /v2/search`, `GET /v2/search/pins` and `GET /v2/needs`. The code generates the exact schema: `docs/openapi/v2-search.openapi.json` (`npm run openapi:v2-search`). That file holds a saved example answer for each case. This page says what the schema cannot: the rules behind it. Engine rules: [v2-rules-engine.md](v2-rules-engine.md). Pipeline and flags: [v2-search.md](v2-search.md).

## For any client

- **Every answer is a JSON object at the root**, an error answer too. No route answers with a root array. A chatbot builder that cannot parse a root array (Twilio) can read every answer.
- **A client branches on `kind`, `about` and `level`.** A question has no `id`. A client that does not know a value follows the [promises](#promises-to-a-client).
- **A missing part is a notice, never a silent gap.** `notices[]` lists what the caller should know. A field that is `null` or `""` says "unknown", never "zero".
- **Names:** every code in the answer has its name in `need_names` (code to name, in the request `locale`). A client needs no list of its own. `GET /v2/needs` lists the 16 need areas and their needs.
- **No client limit is sent.** The API keeps no count across answers.

## Answer of `/v2/search`

| Field                                                                         | Meaning                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                      |
| ----------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `total_items`                                                                 | Services or locations found (see `grouped_by`). Can be larger than `results`.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                |
| `results[]`                                                                   | One item per result, see [A result](#a-result).                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                              |
| `crisis_more[]`                                                               | Page 1 of a crisis search: up to 7 more crisis lines. Same item as `results[]`.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                              |
| `intent`                                                                      | What the search read from the request: `query`, `taxonomy?`, `needs[]` (`value`, `source`, `state`, `confidence?`, `description?`, `urgency`), `urgency` (`value`, `source`, `state`).                                                                                                                                                                                                                                                                                                                                                                                       |
| `location`                                                                    | The places of the request, see [Location](#location). Always sent.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                           |
| `questions[]`                                                                 | The questions, see [Questions](#questions). Always sent; `[]` when there is none.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                            |
| `phone_line`                                                                  | `{label, number}`: a number to call. Sent when the search has no results, and with the `may_not_match` notice.                                                                                                                                                                                                                                                                                                                                                                                                                                                               |
| `notices[]`                                                                   | `{code, text}`; `old_parameter` adds `parameter`, `replaced_by`, `until?`. Codes: `partial_results` (always sent when some results or their counts could not be read), `weak_match`, `no_nearby_results`, `need_tabs_failed`, `town_lookup_failed`, `group_size_unknown` (the other locations of a service could not be read), `may_not_match` (the text has no clear need and the results do not hold its words; its text is in the request `locale` and can be shown to the person), `old_parameter`. Notices are built per request after the cache read and never cached. |
| `need_names`                                                                  | Code to name.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                |
| `facets`, `need_tabs`, `pins`, `grouped_by`, `model_version`, `rules_version` | As before. `rules_version` is top-level only.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                |
| `debug`                                                                       | Search engine internals (`took`, `timed_out`, `_shards`, `max_score`, `relevance_cutoff`, per-result `hits[]` with `index`, `score`, `sort`), the area settings used (`distance`, `radius_match`, `unlocated`), `matched_text[]` (the query words of each place in `location.typed`, same order) and `offer_reason` (`weak_match` or `several_places`). Only with `debug=true`.                                                                                                                                                                                              |

### A result

Text is `""` when unknown, a number is `null`, a list is `[]`, an object is `{}`.

| Group                       | Fields                                                                                                                                                                                                                                                                                       |
| --------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Service                     | `id`, `service_name`, `service_own_name`, `service_alternate_name`, `service_description`, `service_summary`, `service_alert`, `service_alert_start_date`, `description`, `summary`, `eligibility`, `application_process`, `phone`, `url`, `email`, `schedule`, `minimum_age`, `maximum_age` |
| Organization                | `organization_id`, `organization_name`, `organization_alternate_name`, `organization_description`, `organization_summary`                                                                                                                                                                    |
| Place                       | `location_name`, `location_alternate_name`, `location_description`, `location_summary`, `address` (`address_1`, `address_2`, `city`, `state`, `postal_code`, `country`, `type`), `lat`, `lng`                                                                                                |
| Ids                         | `tenant_id`, `service_id`, `service_at_location_id`, `service_area_id`                                                                                                                                                                                                                       |
| Labels                      | `taxonomies` (with `old_codes`, `use_references`, `see_also_references`), `taxonomy_names`, `facets`, `attribute_values`, `attribution`, `priority`, `pinned`                                                                                                                                |
| This search (each optional) | `distance_miles`, `matched_needs` (a list of need codes), `group_key`, `folded`, `group_size`, `group_total`, `crisis_pin`                                                                                                                                                                   |

`service_name` and `description` are the display texts of the listing. The tenant's data build sets them: `service_name` can join the service and the location (`Food Pantry | Main Office`), and `description` can be the text of the location. The service record's own texts are `service_own_name` and `service_description`.

A client with a body limit (Twilio: 64 kB) sends a smaller `limit`.

### Location

`{ "typed": [place], "selected": [place] }`. Each list is `[]` when empty. A place is `{ name, id, type, lat, lng, used }`.

- `typed`: places named in the query. `selected`: the `region` ids the client sent, in order, or the point it sent. A sent point has `name`, `id` and `type` `""`. A point sent beside `region` only sets the origin of `sort=distance` and is not listed.
- `name` always holds the state, once: `Seattle, WA`. `type` is `place`, `county`, `zip` or `state`.
- A typed place with `used: true`: the search ran there. `selected` was not used and is the fallback: send it again with `town=off`.
- A selected place with `used: true`: a typed place is only a suggestion.
- Nothing used: no place limit, except the `geometry` of a `POST` body, which is not listed.
- A selected region that could not be read keeps its `id`; its other fields are `""` or `null`.
- `selected` is built from the request after the answer cache read, so it is never another person's place.

## Questions

Every question has `kind`, `about`, `level`, `stem`, `options[]`, `multi_select`, `allow_other`, `none_of_these`; the danger question also has `hotlines`. An option is `{label, parameter, value, results_count, preselected?, secondary?, description?}`. `results_count` is `null` when the server did not count, and a counted 0 stays.

`about` is `{code, name}` of one need area, with the name in the request `locale`, or `null`. `level` says how important the question is:

| `level` | Questions                                        | Where a page shows it                     |
| ------- | ------------------------------------------------ | ----------------------------------------- |
| 1       | `emergency`, strong danger sign                  | Over everything.                          |
| 2       | `emergency`, weaker danger sign                  | Above the results.                        |
| 2       | `urgency`                                        | Beside the results; it never blocks them. |
| 2       | `narrow`, the one question worth an answer first | Before the results.                       |
| 3       | any other `narrow`, every `broaden`              | Beside the results.                       |

The answer has no limit on the number of questions. At most 1 `narrow` question has level 2; the others have level 3. Questions come in the order to show them. A question never has fewer than 2 options (a question that would is left out).

### Promises to a client

1. **A question with `hotlines` is a safety question, and it is always `questions[0]`.** A client tests whether `questions[0].hotlines` is present, not for the word `emergency`. A new safety question follows the same rule.
2. **A client can show any question without knowing its `kind`:** show `stem`, show the option labels, and send `parameter=value` for each pick. When the question has `hotlines`, also show its numbers; such a question can have no options.
3. **`kind` can get new values.** A client that does not know one uses promise 2, or shows the results. It never stops, and it never skips a question with `hotlines`.

| `kind`      | `about`                                                | Asks                                                                                                     | Options                                                                                     | Order of the options                                                                                                                              |
| ----------- | ------------------------------------------------------ | -------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------- |
| `emergency` | `null`                                                 | Is the person in danger                                                                                  | 3 (`urgency` `U-0`, `U-1`, `U-2`); none on the caller-`U-0` form, which only has `hotlines` | Fixed: "in danger", "safe, need help today", "safe, need help soon".                                                                              |
| `urgency`   | `null`                                                 | How soon. `intent.urgency.state` is `use` when the search already uses the guess, `ask` when it does not | 4 (`urgency` `U-1` to `U-4`); the guess is `preselected`                                    | Fixed, soonest first.                                                                                                                             |
| `narrow`    | `null`                                                 | Which need area                                                                                          | Every eligible area (up to 16), or only the areas in play when the text fits several        | Model score plus count bonus, high to low. No model score: the default areas (Housing, Food, Money) first, then vocabulary order; a 0 count last. |
| `narrow`    | the area                                               | Which kind of help in the area                                                                           | Every eligible need of the area                                                             | Score order. `secondary: true` options belong behind "Show more".                                                                                 |
| `broaden`   | the guessed area, or `null` for the list of every area | What else the person needs                                                                               | Every kind of the area, or every area                                                       | Score order; the guess is `preselected`.                                                                                                          |

Score order: the classifier score plus a count bonus (`0.3 x log(1 + count) / log(1 + highest count of the question)`), high to low; ties keep build order. A `narrow` question with `about: null` and the `weak_match` notice says that the text found nothing. While a danger signal is on, crisis areas come first and no option is `secondary`. Questions: the emergency question first, then questions that change the results, then the broaden questions, then by priority.

### One question at a time

With `clarify=step`, `questions` has at most one question. The API picks the first that exists:

1. the safety question (it has `hotlines`);
2. the `narrow` question of `level` 2;
3. the urgency question.

Broaden questions are never sent. A `narrow` question of `level` 3 is never sent either.

`level` and `kind` still tell where the results go. For a `narrow` question of level 2, wait for the answer before you show them. For a question of level 1, show the safety question over everything. For any other question, show the results under it. No question means: show the results.

After `urgency=U-0` (the person is in danger), the safety question has no options and comes on every call. It asks nothing: show its numbers and the results.

The API keeps nothing between calls. When a person skips a question, send the skip, or the same question comes back:

- urgency question: `urgency=U-X`;
- safety question: `crisis=unanswered`;
- need question: `unanswered=<codes>`, with the code of every option of the question. A wider need question can follow; skip it the same way.

`clarification.notice` stays only with a need question. The results and all other fields are the same as with `auto`. `need_names` names only the codes that the answer holds.

## Request

| Name                       | Meaning                                                                                     |
| -------------------------- | ------------------------------------------------------------------------------------------- |
| `lat`, `lng`               | The search point. Both or neither; `lat` within -90 to 90, `lng` within -180 to 180.        |
| `clarify`                  | `auto` (default), `step` (one question at a time) or `never` (only the emergency question). |
| `not_needed`, `unanswered` | Need codes the person turned down or skipped.                                               |
| `crisis`                   | `yes`, `no`, `unanswered`.                                                                  |
| `debug`                    | `true` adds the `debug` block.                                                              |

An unknown parameter is a `400` on every route. An error answer keeps `status`, `message`, `path`, `method`, `tenant` and adds `errors[]` of `{parameter, code, message}`.

### Old names

An old name works until a date set after the client agrees; each use adds an `old_parameter` notice and the parameter is `deprecated` in OpenAPI. Old and new together with different values is a `400`.

| Old               | New             |
| ----------------- | --------------- |
| `coords=lng,lat`  | `lat` and `lng` |
| `passed_needs`    | `not_needed`    |
| `crisis=declined` | `crisis=no`     |
| `area_match`      | none (ignored)  |

## `GET /v2/search/pins`

Each pin has `lat` and `lng`, as the pins in the answer. The old `coordinates: [lng, lat]` is gone.

## What changed against `development`

The `clarification` block is gone. Each field and its new place:

| Before                                           | Now                                                               |
| ------------------------------------------------ | ----------------------------------------------------------------- |
| `clarification.questions[]`                      | `questions[]`                                                     |
| `clarification.rules_version`                    | `rules_version`                                                   |
| `clarification.notice`                           | `notices[]`, code `may_not_match`, same text                      |
| `clarification.phone_line`                       | `phone_line`                                                      |
| question `kind` `urgency_ask`, `urgency_confirm` | `urgency`; `intent.urgency.state` `ask` or `use` tells them apart |
| question `kind` `start`, `spread`, `no_match`    | `narrow` with `about: null`                                       |
| question `kind` `area`                           | `narrow` with the area                                            |
| question `about` (a code or `""`)                | `about` `{code, name}` or `null`                                  |
| question `type`                                  | `kind`                                                            |
| question `placement`                             | `level`                                                           |

The list of breaking changes is made with `oasdiff breaking` on the two OpenAPI files. It is in the body of the PR that merges `switch-day/v2-api`. The renames in the sections above are the readable form of it.
