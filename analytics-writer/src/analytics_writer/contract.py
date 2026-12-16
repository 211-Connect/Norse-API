"""The event contract as the writer checks it.

Mirrors the DTOs in Norse-API src/analytics/contract (see docs/analytics-event-contract.md),
plus the limits the database enforces and the DTOs do not: text without NUL, integers within
int4, searchId equal to eventId on a search, rank only with a searchId. A change to the DTOs
needs the matching change here.
"""

import re
from typing import Annotated, Any, Literal
from uuid import UUID

from pydantic import (
    AfterValidator,
    AwareDatetime,
    BaseModel,
    BeforeValidator,
    ConfigDict,
    Field,
    Strict,
    StrictBool,
    StrictInt,
    StrictStr,
    ValidationError,
    model_validator,
)

QUERY_MAX_LENGTH = 500  # Norse-API MAX_QUERY_LENGTH
ID_MAX_LENGTH = 128
NEED_CODE_MAX_LENGTH = 64
UTM_SOURCE_MAX_LENGTH = 100
HOST_MAX_LENGTH = 253
SEARCH_LIMIT_MAX = 300
NEEDS_MAX = 50  # Norse-API NEEDS_MAX
INT4_MAX = 2_147_483_647


def _no_nul(value: str) -> str:
    if "\x00" in value:
        raise ValueError("text must not contain a NUL character")
    try:
        value.encode("utf-8")
    except UnicodeEncodeError:
        # A lone UTF-16 surrogate ("\ud800" in JSON) that PostgreSQL cannot store.
        raise ValueError("text must be valid Unicode") from None
    return value


_RFC3339 = re.compile(r"^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d+)?(Z|[+-]\d{2}:\d{2})$")


def _rfc3339(value: Any) -> Any:
    if not isinstance(value, str) or not _RFC3339.match(value):
        raise ValueError("must be an RFC 3339 date-time with a T and a zone")
    return value


_UUID = re.compile(r"^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$")


def _uuid_text(value: Any) -> Any:
    # Only the hyphenated form, as class-validator's IsUUID; pydantic alone also takes others.
    if not isinstance(value, str) or not _UUID.match(value):
        raise ValueError("must be a UUID in the 8-4-4-4-12 form")
    return value


def _uuid7(value: UUID) -> UUID:
    # The version digit only, as class-validator's IsUUID('7'); UUID.version also wants the RFC variant.
    if str(value)[14] != "7":
        raise ValueError("must be a UUIDv7")
    return value


Text = Annotated[StrictStr, AfterValidator(_no_nul)]
Id = Annotated[Text, Field(min_length=1, max_length=ID_MAX_LENGTH)]
NeedCode = Annotated[Text, Field(min_length=1, max_length=NEED_CODE_MAX_LENGTH)]
Uuid = Annotated[UUID, BeforeValidator(_uuid_text)]
Uuid7 = Annotated[Uuid, AfterValidator(_uuid7)]
Timestamp = Annotated[AwareDatetime, BeforeValidator(_rfc3339)]
Int4 = Annotated[StrictInt, Field(le=INT4_MAX)]
Number = Annotated[float, Strict(), Field(allow_inf_nan=False)]
Zip = Annotated[Text, Field(pattern=r"^[0-9]{5}$")]
State = Annotated[Text, Field(pattern=r"^[A-Z]{2}$")]
Urgency = Literal["U-0", "U-1", "U-2", "U-3", "U-4", "U-X"]


class Closed(BaseModel):
    """An unknown field fails, as the DTOs' forbidNonWhitelisted."""

    model_config = ConfigDict(extra="forbid", frozen=True)


class UserPlace(Closed):
    zip: Zip | None = None
    city: Text | None = None
    county: Text | None = None
    countyFips: Zip | None = None
    state: State | None = None


class SearchPlace(UserPlace):
    mode: Text | None = None
    distance: Annotated[Number, Field(ge=0)] | None = None
    cell: Text | None = None


class CacheHits(Closed):
    classify: StrictBool | None = None
    embedding: StrictBool | None = None
    answer: StrictBool | None = None


class NeedState(Closed):
    code: NeedCode
    state: Literal["use", "ask"]
    source: Literal["caller", "inferred"]
    confidence: Annotated[Number, Field(ge=0, le=1)] | None = None


class UrgencyState(Closed):
    value: Urgency
    source: Literal["caller", "inferred", "default"]
    state: Literal["use", "ask", "drop"]


class SearchRequest(Closed):
    needs: Annotated[list[NeedCode], Field(max_length=NEEDS_MAX)]
    passedNeeds: Annotated[list[NeedCode], Field(max_length=NEEDS_MAX)]
    urgency: Urgency | None = None


class EventBase(Closed):
    event: str
    eventId: Uuid7
    eventVersion: Literal[1]
    ts: Timestamp
    tenantId: Uuid
    sessionId: Id | None = None
    surface: Literal["website", "widget", "api"]
    consumerId: Id | None = None


class SearchEvent(EventBase):
    event: Literal["search"]
    searchId: Uuid7
    parentRequestId: Uuid7 | None = None
    refinementType: (
        Literal["next_page", "refine", "widened_distance", "answered_questions"] | None
    ) = None
    widgetId: Id | None = None
    websiteId: Uuid | None = None
    utmSource: Annotated[Text, Field(min_length=1, max_length=UTM_SOURCE_MAX_LENGTH)] | None = None
    referrerHost: Annotated[Text, Field(min_length=1, max_length=HOST_MAX_LENGTH)] | None = None
    botVerdict: Literal["allow", "bot", "challenge", "error"] | None = None
    page: Annotated[Int4, Field(ge=1)]
    limit: Annotated[StrictInt, Field(ge=1, le=SEARCH_LIMIT_MAX)]
    userPlace: UserPlace | None = None

    # What the search found. Required on both kinds: a cache hit carries the fields of the
    # search whose results it shows (ISS-3068).
    apiVersion: Literal["v1", "v2"]
    engine: Text | None = None
    modelVersion: Text | None = None
    rulesVersion: Text | None = None
    queryType: Text | None = None
    query: Annotated[Text, Field(max_length=QUERY_MAX_LENGTH)] | None = None
    locale: Annotated[Text, Field(min_length=1)]
    limitedLocale: StrictBool | None = None
    request: SearchRequest | None = None
    needs: Annotated[list[NeedState], Field(max_length=NEEDS_MAX)]
    urgency: UrgencyState | None = None
    questions: list[Annotated[Text, Field(min_length=1)]]
    place: SearchPlace | None = None
    filters: list[Text] | None = None
    resultCount: Annotated[Int4, Field(ge=0)]
    weakMatch: StrictBool | None = None
    results: list[Id]

    @model_validator(mode="after")
    def _search_id_is_event_id(self) -> "SearchEvent":
        if self.searchId != self.eventId:
            raise ValueError("searchId must equal eventId")
        return self


class SearchFromApiEvent(SearchEvent):
    servedFrom: Literal["norse_api"]
    requestId: Uuid7
    cacheHits: CacheHits | None = None
    latencyMs: Annotated[Int4, Field(ge=0)] | None = None


class SearchFromCacheEvent(SearchEvent):
    surface: Literal["website", "widget"]
    servedFrom: Literal["norse_cache"]
    resultsFromSearchId: Uuid7


class ResourceFetchEvent(EventBase):
    event: Literal["resource_fetch"]
    requestId: Uuid7
    searchId: Uuid7 | None = None
    rank: Annotated[Int4, Field(ge=1)] | None = None
    serviceAtLocationId: Id
    entry: Literal["search_card", "topic_card", "deep_link"] | None = None  # ISS-3069
    outcome: Literal["found", "not_found", "error"]

    @model_validator(mode="after")
    def _rank_needs_search(self) -> "ResourceFetchEvent":
        if self.rank is not None and self.searchId is None:
            raise ValueError("rank needs a searchId")
        return self


Event = SearchFromApiEvent | SearchFromCacheEvent | ResourceFetchEvent


class InvalidEvent(Exception):
    """The payload breaks the contract; reason says why."""

    def __init__(self, reason: str):
        super().__init__(reason)
        self.reason = reason


def parse_event(raw: Any) -> Event:
    """Picks the class by event, and for a search by servedFrom, then checks the payload."""
    if not isinstance(raw, dict):
        raise InvalidEvent("event is not an object")
    match raw.get("event"), raw.get("servedFrom"):
        case "search", "norse_api":
            cls = SearchFromApiEvent
        case "search", "norse_cache":
            cls = SearchFromCacheEvent
        case "search", other:
            raise InvalidEvent(f"unknown servedFrom: {_short(other)}")
        case "resource_fetch", _:
            cls = ResourceFetchEvent
        case other, _:
            raise InvalidEvent(f"unknown event: {_short(other)}")
    try:
        return cls.model_validate(raw)
    except ValidationError as error:
        raise InvalidEvent(_describe(error)) from None


def _short(value: Any) -> str:
    """A client's value as kept in a dead letter and a log: a short string, else only its type."""
    if isinstance(value, str):
        return repr(value[:50])
    return type(value).__name__ if value is not None else "missing"


def _describe(error: ValidationError) -> str:
    parts = []
    for item in error.errors(include_url=False, include_input=False):
        where = ".".join(str(p) for p in item["loc"]) or "event"
        parts.append(f"{where}: {item['msg']}")
    return "; ".join(parts)
