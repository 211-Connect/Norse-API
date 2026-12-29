# v2 search: request and answer contract

The contract of `GET /v2/search`, `POST /v2/search`, `GET /v2/search/pins` and `GET /v2/needs`. The code generates the exact schema: `docs/openapi/v2-search.openapi.json` (`npm run openapi:v2-search`). That file holds a saved example answer for each case. This page says what the schema cannot: the rules behind it. Engine rules: [v2-rules-engine.md](v2-rules-engine.md). Pipeline and flags: [v2-search.md](v2-search.md).

## For any client

- **Every answer is a JSON object at the root**, an error answer too. No route answers with a root array. A chatbot builder that cannot parse a root array (Twilio) can read every answer.
- **A client branches on `kind`, `about` and `level`.** A question has no `id`. A client that does not know a value follows the [promises](#promises-to-a-client).
- **A missing part is a notice, never a silent gap.** `notices[]` lists what the caller should know. A field that is `null` or `""` says "unknown", never "zero".
- **Names:** every code in the answer has its name in `need_names` (code to name, in the request `locale`). A client needs no list of its own. `GET /v2/needs` lists the 16 need areas and their needs.
- **No client limit is sent.** The API keeps no count across answers.
- **A later page is true to its list, or fails.** For 5 minutes after a complete search, a later page of its list is read from the order that search saved. When a page after the first cannot be read completely, the answer is `503` (`service_unavailable`): send the same request again. Page 1 answers `200` with the `partial_results` notice instead: ask page 1 again before you read later pages. With no saved list, a later page that reads completely is decided again and answers `200`. An answer with an emergency question is always `200`, on every page.

## Answer of `/v2/search`

| Field                                                                         | Meaning                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                    |
| ----------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `total_items`                                                                 | Services or locations found (see `grouped_by`). Can be larger than `results`.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                              |
| `results[]`                                                                   | One item per result, see [A result](#a-result).                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                            |
| `crisis_more[]`                                                               | Page 1 of a crisis search: up to 7 more crisis lines. Same item as `results[]`.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                            |
| `intent`                                                                      | What the search read from the request: `query`, `taxonomy?`, `needs[]` (`value`, `source`, `state`, `confidence?`, `description?`, `urgency`), `urgency` (`value`, `source`, `state`).                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                     |
| `location`                                                                    | The places of the request, see [Location](#location). Always sent.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                         |
| `questions[]`                                                                 | The questions, see [Questions](#questions). Always sent; `[]` when there is none.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                          |
| `phone_line`                                                                  | `{label, number}`: a number to call. Sent when the search has no results, and with the `may_not_match` notice.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                             |
| `notices[]`                                                                   | `{code, text}`; `old_parameter` adds `parameter`, `replaced_by`, `until?`. `organization_named` (the text names an organization and `organization_name` is not sent) adds `organization_name`, the value to send, and `words`, the part of the searched text (`corrected_query` when present) that names it. Codes: `partial_results` (always sent when the list could not be read completely; on a later page only beside an emergency question), `weak_match`, `no_nearby_results`, `need_tabs_failed`, `town_lookup_failed`, `corrected_query` (the field of the same name stays), `group_size_unknown` (the other locations of a service could not be read), `may_not_match` (the text has no clear need and the results do not hold its words; its text is in the request `locale` and can be shown to the person), `organization_named`, `old_parameter`. Notices are built per request after the cache read and never cached. |
| `need_names`                                                                  | Code to name.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                              |
| `facets`, `need_tabs`, `pins`, `grouped_by`, `model_version`, `rules_version` | As before, plus `need_tabs[].facets`: the filter counts of that tab. Show them while the tab is open. `rules_version` is top-level only.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                   |
| `debug`                                                                       | Search engine internals (`took`, `timed_out`, `_shards`, `max_score`, `relevance_cutoff`, per-result `hits[]` with `index`, `score`, `sort`), the area settings used (`distance`, `radius_match`, `unlocated`), `matched_text[]` (the query words of each place in `location.typed`, same order) and `offer_reason` (`weak_match` or `several_places`). Only with `debug=true`.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                            |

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

`about` is `{code, name}` of one need area, with the name in the request `locale`, or `null`. `level` alone says where the question goes:

| `level` | Where a page shows it                       | Questions                                                                                                                 |
| ------- | ------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------- |
| 1       | Over everything                             | `emergency`, strong danger sign                                                                                           |
| 2       | Before the results                          | `narrow`, the one worth an answer first                                                                                   |
| 3       | Beside the results, which never wait for it | `emergency`, weaker danger sign; `urgency`; any other `narrow`; `broaden`; every other question while a danger sign is on |

A question with `hotlines` is always first and never skipped, also at level 3. The Norse pages show it above the results.

The answer has no limit on the number of questions. At most 1 question has level 2. Questions come in the order to show them. A question never has fewer than 2 options (a question that would is left out).

### Promises to a client

1. **A question with `hotlines` is a safety question, and it is always `questions[0]`.** A client tests whether `questions[0].hotlines` is present, not for the word `emergency`. A new safety question follows the same rule.
2. **A client can show any question without knowing its `kind`:** show `stem`, show the option labels, and send `parameter=value` for each pick. When the question has `hotlines`, also show its numbers; such a question can have no options.
3. **`kind` can get new values.** A client that does not know one uses promise 2, or shows the results. It never stops, and it never skips a question with `hotlines`.

| `kind`      | `about`                                                | Asks                                                                                                     | Options                                                                                | Order of the options                                                                                                                              |
| ----------- | ------------------------------------------------------ | -------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------- |
| `emergency` | `null`                                                 | Is the person in danger, and how soon do they need help                                                  | 5 (`urgency` `U-0` to `U-4`); none on the caller-`U-0` form, which only has `hotlines` | Fixed: "in danger", "today", "this week", "later", "planning ahead".                                                                              |
| `urgency`   | `null`                                                 | How soon. `intent.urgency.state` is `use` when the search already uses the guess, `ask` when it does not | 4 (`urgency` `U-1` to `U-4`); the guess is `preselected`                               | Fixed, soonest first.                                                                                                                             |
| `narrow`    | `null`                                                 | Which need area                                                                                          | Every eligible area (up to 16), or only the areas in play when the text fits several   | Model score plus count bonus, high to low. No model score: the default areas (Housing, Food, Money) first, then vocabulary order; a 0 count last. |
| `narrow`    | the area                                               | Which kind of help in the area                                                                           | Every eligible need of the area                                                        | Score order. `secondary: true` options belong behind "Show more".                                                                                 |
| `broaden`   | the guessed area, or `null` for the list of every area | What else the person needs                                                                               | Every kind of the area, or every area                                                  | Score order; the guess is `preselected`.                                                                                                          |

Score order: the classifier score plus a count bonus (`0.3 x log(1 + count) / log(1 + highest count of the question)`), high to low; ties keep build order. A `narrow` question with `about: null` and the `weak_match` notice says that the text found nothing. While a danger signal is on, crisis areas come first and no option is `secondary`. Questions: the emergency question first, then questions that change the results, then the broaden questions, then by priority.

### One question at a time

With `clarify=step`, `questions` has at most one question. The order is the same in every search:

1. How soon: the `urgency` question. With a danger sign, the safety question (it has `hotlines`) takes its place: the same stem and choices, with "I'm in danger right now" (`U-0`) first. An answer of `U-1` to `U-4` ends this step.
2. Which area: the `narrow` question with `about: null`, when the area is not known.
3. Which kind of help: the `narrow` question about one area, when the kind is not known.
4. No question: show the results.

Step 1 comes in every search, also when `auto` has no urgency question. It ends when the request has an `urgency` or a `crisis` answer. Two cases have no step 1 to 3, only the safety question: a language other than `en` and `es`, and a tenant with AI classification off.

`broaden` questions are never sent. Every answer also holds the results it has, and `level` tells where they go. Level 1: show the safety question over everything. Level 2: wait for the answer before you show them. Level 3: show the results under the question.

After `urgency=U-0` (the person is in danger), the safety question has no options and comes on every call. It asks nothing: show its numbers and the results.

The API keeps nothing between calls: send every earlier answer again. When a person skips a question, send the skip, or the same question comes back:

- urgency question or safety question: `urgency=U-X` (`crisis=unanswered` also skips the safety question). With a danger sign, the crisis results stay first, but the hotlines of the question are gone. So a skip belongs to one search text: when the person types a new text, leave out the earlier `urgency`;
- need question: `unanswered=<codes>`, with the code of every option of the question. A wider need question can follow; skip it the same way.

The `may_not_match` notice stays only with a `narrow` question. The results and all other fields are the same as with `auto`. `need_names` names only the codes that the answer holds.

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

An old name works until a date set after the client agrees; each use adds an `old_parameter` notice and the parameter is `deprecated` in OpenAPI. `passed_needs` and `not_needed` together are joined into one list; any other old and new name together with different values is a `400`.

| Old               | New             |
| ----------------- | --------------- |
| `coords=lng,lat`  | `lat` and `lng` |
| `passed_needs`    | `not_needed`    |
| `crisis=declined` | `crisis=no`     |
| `area_match`      | none (ignored)  |

## `GET /v2/needs`: the need list

A **need** is one thing a person lacks, with a fixed code: `N-HOU-02` is "Keeping My Home". The list has 16 areas, each with its needs. `locale` is required.

| Field          | On         | What it says                                                             |
| -------------- | ---------- | ------------------------------------------------------------------------ |
| `code`, `name` | area, need | The code to send, and the name to show.                                  |
| `description`  | area, need | A short text that can be said to the person.                             |
| `formal_name`  | area, need | The name that social workers use: "Housing Instability".                 |
| `definition`   | area, need | What the person lacks. The training of the model followed this text.     |
| `tell_apart`   | need       | When to pick this need and when to pick another one, or both.            |
| `near_needs`   | need       | Codes of the needs that are easy to confuse with this one. Can be empty. |

`description`, `formal_name`, `definition` and `tell_apart` are English only. A field with no text is absent.

**To pick a need:** read `definition`, then `tell_apart`, then the same two fields of each need in `near_needs`.

**Worked example: a person asks for Medicaid.**

1. "Government Benefits" (`N-MON-03`) looks right, because its short `description` names Medicaid.
2. Its `tell_apart` says: `Health coverage is "Getting Health Insurance" (N-HLT-02).`
3. The `definition` of `N-HLT-02` is about health coverage.
4. Send `needs=N-HLT-02`.

When `description` and `definition` disagree, follow `definition`. The texts explain what the model aims for. The model does not read them during a search, so its pick can differ.

The API builds the list from the need vocabulary with `scripts/generate-sune-needs.py`. Change a text in the vocabulary, not in this repository.

## `GET /v2/search/pins`

Each pin has `lat` and `lng`, as the pins in the answer. The old `coordinates: [lng, lat]` is gone.

## What changed against `development`

The list of breaking changes is made with `oasdiff breaking` on the two OpenAPI files. It is in the body of the PR that merges `switch-day/v2-api`. The renames in the sections above are the readable form of it.
