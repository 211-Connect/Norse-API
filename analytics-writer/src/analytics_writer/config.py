import os
from dataclasses import dataclass

EVENTS_QUEUE = "analytics-events"
DEAD_QUEUE = "analytics-events-dead"


@dataclass(frozen=True)
class Config:
    redis_url: str
    database_url: str
    port: int
    events_queue: str = EVENTS_QUEUE
    dead_queue: str = DEAD_QUEUE

    @staticmethod
    def from_env() -> "Config":
        return Config(
            redis_url=_required("ANALYTICS_REDIS_URL"),
            database_url=_required("ANALYTICS_WRITER_DATABASE_URL"),
            port=int(os.environ.get("ANALYTICS_WRITER_PORT", "9464")),
        )


def _required(name: str) -> str:
    value = os.environ.get(name, "").strip()
    if not value:
        raise SystemExit(f"{name} is not set")
    return value
