"""Writes events to the analytics database.

The writer role may only INSERT. Hence a bare ON CONFLICT DO NOTHING (a conflict target needs
SELECT) and no RETURNING: the number of new rows comes from the statement's row count.
"""

from dataclasses import dataclass

import psycopg
from psycopg import sql

from .contract import Event
from .rows import Row, table_rows


@dataclass
class Stored:
    inserted: int = 0
    duplicates: int = 0


async def store_events(conn: psycopg.AsyncConnection, events: list[Event]) -> Stored:
    """Stores the events in one transaction: all of them or, on any error, none."""
    stored = Stored()
    if not events:
        return stored
    async with conn.transaction():
        for table, rows in table_rows(events):
            if not rows:
                continue
            added = await _insert(conn, table, rows)
            if table != "search_event_needs":
                stored.inserted += added
                stored.duplicates += len(rows) - added
    return stored


async def _insert(conn: psycopg.AsyncConnection, table: str, rows: list[Row]) -> int:
    columns = list(rows[0])
    one_row = sql.SQL("({})").format(sql.SQL(", ").join(sql.Placeholder() * len(columns)))
    statement = sql.SQL("INSERT INTO analytics.{} ({}) VALUES {} ON CONFLICT DO NOTHING").format(
        sql.Identifier(table),
        sql.SQL(", ").join(map(sql.Identifier, columns)),
        sql.SQL(", ").join([one_row] * len(rows)),
    )
    params = [row[c] for row in rows for c in columns]
    async with conn.cursor() as cur:
        await cur.execute(statement, params)
        return cur.rowcount
