# Analytics database

Schema of the Analytics V2 database (PostgreSQL 15 or newer, built with lz4): raw events, monthly partitions and
daily aggregates. Design: https://claude.ai/artifact/3FYAoahqoxcwKdWi3kXHHr

Norse-API does not run these migrations and does not connect to this database. The files live here;
the analytics writer runs the pending ones when it starts (Deploy, below).

## Rules

- Migrations are plain SQL, written by hand. No tool generates them, ORMs included: the schema uses
  partitions, triggers and functions that models cannot describe.
- A migration runs as `analytics_migrator`, never as the admin, so that role owns every object.
- A migration must work with the Norse-API and the writer already running: add in one release; drop or
  rename only after no running version needs the old form.
- A migration that changes an existing table starts with `SET LOCAL lock_timeout = '5s'`: waiting behind
  a long query would hold up the writer's inserts.
- Never edit a migration that has run anywhere but your machine; add a new one.
- A migration that adds an event table also grants the writer INSERT on it, adds its partitions and
  adds it to the `analytics.events` view.

## Local setup

Install [dbmate](https://github.com/amacneil/dbmate) (`brew install dbmate`), then from the repo
root:

```sh
docker compose up -d analytics-redis analytics-db   # compose.yaml: ports 6380 and 5433

cd analytics-db
cp .env.example .env   # once; git ignores .env. dbmate reads it from the current directory.
dbmate migrate

# test: one rolled-back transaction, prints "schema test passed"
psql "postgresql://analytics_admin:analytics@localhost:5433/analytics" -f test/schema.test.sql
```

The local writer (`docker compose up -d --build`) also runs the pending migrations, the ones in the
image it was built with.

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

The analytics writer runs `dbmate migrate` when it starts, before it takes a job
(`src/analytics/v2/writer/migrate.ts`). dbmate and the migrations are in the Norse-API image. It needs
`ANALYTICS_MIGRATOR_DATABASE_URL`: the `analytics_migrator` connection string, straight to the database
and not through a connection pool (the migration lock needs one session), with `sslmode=require`.
Without it the writer skips the migrations and a person runs them.

- **A migration fails:** the writer does not start and logs why. The events wait in the queue, and
  Norse-API keeps working. Correct that same file in a new commit: it was not applied, and a further
  migration would only run after it. For a passing cause (a lock, the database down) the container's
  restart is enough.
- **Undoing a migration** is done by hand. Deploy the older version first, or the writer applies the
  migration again; then run `dbmate rollback` from a checkout that still has the file. It deletes
  what the migration added, data included.

A change in `analytics-db/migrations` alone does not start the deploy workflow: it runs with the next
image that is built. CI does not run the migrations either, so test them locally (Local setup).
