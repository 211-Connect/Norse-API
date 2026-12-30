# Analytics database

Schema of the Analytics V2 database (PostgreSQL 15 or newer, built with lz4): raw events, monthly partitions and
daily aggregates. Design: https://claude.ai/artifact/3FYAoahqoxcwKdWi3kXHHr

Norse-API does not run these migrations and does not connect to this database. The files live here;
a person runs them locally and the deploy workflow runs them on dev and production (Deploy, below).

## Rules

- Migrations are plain SQL, written by hand. No tool generates them, ORMs included: the schema uses
  partitions, triggers and functions that models cannot describe.
- A migration runs as `analytics_migrator`, never as the admin, so that role owns every object.
- A migration must work with the version already running: the deploy runs it first, so the old code
  uses the new schema for a while. Add in one release; drop or rename only after no running version
  needs the old form.
- Never edit a migration that has run anywhere but your machine; add a new one.
- A migration that adds an event table also grants the writer INSERT on it, adds its partitions and
  adds it to the `analytics.events` view.

## Local setup

Install [dbmate](https://github.com/amacneil/dbmate) (`brew install dbmate`), then from the repo
root:

```sh
docker compose up -d   # compose.yaml: analytics-redis on 6380, analytics-db on 5433

cd analytics-db
cp .env.example .env   # once; git ignores .env. dbmate reads it from the current directory.
dbmate migrate

# test: one rolled-back transaction, prints "schema test passed"
psql "postgresql://analytics_admin:analytics@localhost:5433/analytics" -f test/schema.test.sql
```

Other commands, run from `analytics-db/`: `dbmate status`, `dbmate rollback` (undoes the last
migration), `dbmate new <name>` (creates an empty migration file). `.env` sets the database URL, the
migrations folder and turns off the `pg_dump` schema file; without it dbmate would use another
database and folder.

The test is for a local database only: it locks the raw tables while it runs and uses the fixed
day 2026-12-16.

The writer inserts with a bare `ON CONFLICT DO NOTHING`. It has INSERT only, so a conflict target
such as `ON CONFLICT (event_id, ts)` is refused (the test checks it).

The database container runs `local-roles.sql` when it starts on an empty volume: it creates the
roles (local only; ISS-2913 makes them elsewhere) and sets the password `analytics` on all three,
so `.env.example` works as it is. On a database that did not get it, run it once as the admin:
`psql "postgresql://analytics_admin:analytics@localhost:5433/analytics" -f local-roles.sql`.
`docker compose down -v` deletes both volumes: start again from `docker compose up -d`.

## Deploy

`.github/workflows/deploy.yaml` runs `dbmate migrate` after the image is built and before its deploy
tag is published. Flux deploys only published tags, so a failed migration leaves the old version
running.

- The migration itself is wrong: fix it in a new commit. A re-run uses the same commit and fails again.
- Something else failed (a timeout, a lock, the DigitalOcean API): re-run the failed jobs, but only of
  the **newest** run. An older run would publish its older image with a newer tag, and Flux would
  deploy it.
- Reject a waiting production approval that is out of date. One release waits at a time: with a third
  one, GitHub cancels the second, which then has to be re-run.

| Trigger                    | GitHub Environment | Database                      |
| -------------------------- | ------------------ | ----------------------------- |
| push to `development`      | `dev`              | dev                           |
| release `vX.Y.Z`           | `production`       | production                    |
| prerelease (`vX.Y.Z-rc.1`) | none               | none: Flux does not deploy it |

Each environment (repository Settings → Environments) needs:

- secret `ANALYTICS_MIGRATOR_DATABASE_URL`: the `analytics_migrator` connection string, straight to
  the database and not through a connection pool, with `sslmode=require`;
- secret `DO_DATABASE_TOKEN`: a DigitalOcean token that can read and update databases, nothing else;
- variable `ANALYTICS_DB_CLUSTER_ID`: the id of the managed cluster (`doctl databases list`).

Give `production` required reviewers, so a person approves its migrations, and limit it to release
tags; limit `dev` to the `development` branch. Without the settings the workflow stops and
**nothing is deployed**.

The databases accept only their Trusted sources. `scripts/db-trusted-source.sh` adds the runner's IP
for the migration and removes it afterwards, also when the migration failed. If that
last step fails or the runner dies, remove the leftover IP by hand (DigitalOcean → the cluster → Network Access).
Don't edit the Trusted sources while a migration runs: the API replaces the whole list.

Going back to an older version does not undo a migration. That is a manual `dbmate rollback`, in the
order the migration's `down` part describes.

Every pull request runs all migrations up, down and up again with the schema test (`pr-tests.yml`).
