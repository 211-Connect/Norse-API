# Resource list view (`view=list`)

A resource holds `serviceArea`, the outline of the area it serves: up to
70 KB for a statewide service. Only a resource's own page draws it. In answers
with many resources it was most of the response, and Norse passed some of them
to the browser: large favorites lists failed with a 502 (ISS-3181).

`?view=list` leaves `serviceArea` out. The default, `view=full`, returns the
whole resource as before. Any other value is a `400`.

| Endpoint | Resources |
| --- | --- |
| `POST /resource/batch` | `data` |
| `GET /favorite-list/:id` | `favorites` |
| `GET /printable-directories/:id/preview` | `sections[].resources[]` |
| `GET /printable-directories/public/:slug/preview` | `sections[].resources[]` |
| `GET /internal/printable-directory-deliveries/:deliveryId/preview` | `sections[].resources[]` |
| `POST /printable-guides/public/preview` | `sections[].resources[]` |

`GET /resource/:id` has no view: it is what the map reads.

## How it works

`ResourceViewQueryDto` (`src/resource/dto/resource-view.query.dto.ts`) is the
query parameter; the controllers pass it to `ResourceService.findManyByIds`,
which adds `{ $unset: 'serviceArea' }` right after `$match`, so MongoDB never
sends the outline.

## Why a named view and not `fields` or `exclude`

- Each combination of fields would be its own CDN and Redis cache entry.
- The OpenAPI types could not say which fields an answer has.
- Callers would depend on the names of database fields.

To leave out another field, add it to `LIST_VIEW_STAGE` only when no consumer
of `view=list` reads it.
