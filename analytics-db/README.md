# Analytics database

Schema of the Analytics V2 database (PostgreSQL 15 or newer, built with lz4): raw events, monthly partitions and
daily aggregates. Design: https://claude.ai/artifact/3FYAoahqoxcwKdWi3kXHHr

Norse-API does not run these migrations and does not connect to this database. The files live here;
a person runs them locally and the deploy runs them on staging and production (ISS-2928).

## Rules

- Migrations are plain SQL, written by hand. No tool generates them, ORMs included: the schema uses
  partitions, triggers and functions that models cannot describe.
- A migration runs as `analytics_migrator`, never as the admin, so that role owns every object.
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
