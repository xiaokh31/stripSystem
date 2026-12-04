from __future__ import annotations

import os
from datetime import date, datetime, timedelta, timezone, tzinfo
from functools import lru_cache
from zoneinfo import ZoneInfo, ZoneInfoNotFoundError


DEFAULT_OPERATIONAL_TIME_ZONE = "America/Edmonton"

# Alberta stays on MDT (UTC-6) permanently from November 2026 (business decision
# 2026-12-04, matching tzdata 2026e). Images whose system tz data is older would still
# fall back to MST, so the rule is applied explicitly and Edmonton times never depend
# on the installed tz data version. Before this instant every tz data version agrees,
# so history keeps the IANA rules. Keep in sync with
# apps/api/src/common/operational-time.ts and apps/web/src/lib/date-time.ts.
PERMANENT_MDT_TIME_ZONE = "America/Edmonton"
PERMANENT_MDT_FROM_UTC = datetime(2026, 11, 1, 6, 0, tzinfo=timezone.utc)
# The same instant as local wall time (2026-11-01 00:00 MDT).
_PERMANENT_MDT_FROM_LOCAL = datetime(2026, 11, 1, 0, 0)
_PERMANENT_MDT_FROM_UTC_NAIVE = PERMANENT_MDT_FROM_UTC.replace(tzinfo=None)
_MDT_OFFSET = timedelta(hours=-6)
_MDT_DST = timedelta(hours=1)


class OperationalTimeZone(tzinfo):
    """IANA zone wrapper that applies the permanent-MDT rule for America/Edmonton."""

    def __init__(self, key: str) -> None:
        self.key = key
        self._zone = ZoneInfo(key)
        self._permanent_mdt = key == PERMANENT_MDT_TIME_ZONE

    def _is_permanent_mdt_local(self, dt: datetime) -> bool:
        return self._permanent_mdt and dt.replace(tzinfo=None, fold=0) >= _PERMANENT_MDT_FROM_LOCAL

    def utcoffset(self, dt: datetime | None) -> timedelta | None:
        if dt is None:
            return self._zone.utcoffset(dt)
        if self._is_permanent_mdt_local(dt):
            return _MDT_OFFSET
        return self._zone.utcoffset(dt.replace(tzinfo=None))

    def dst(self, dt: datetime | None) -> timedelta | None:
        if dt is None:
            return self._zone.dst(dt)
        if self._is_permanent_mdt_local(dt):
            return _MDT_DST
        return self._zone.dst(dt.replace(tzinfo=None))

    def tzname(self, dt: datetime | None) -> str | None:
        if dt is None:
            return self._zone.tzname(dt)
        if self._is_permanent_mdt_local(dt):
            return "MDT"
        return self._zone.tzname(dt.replace(tzinfo=None))

    def fromutc(self, dt: datetime) -> datetime:
        if dt.tzinfo is not self:
            raise ValueError("fromutc: dt.tzinfo is not self")
        utc_naive = dt.replace(tzinfo=None)
        if self._permanent_mdt and utc_naive >= _PERMANENT_MDT_FROM_UTC_NAIVE:
            return (utc_naive + _MDT_OFFSET).replace(tzinfo=self)
        local = self._zone.fromutc(utc_naive.replace(tzinfo=self._zone))
        return local.replace(tzinfo=self)

    def __repr__(self) -> str:
        return f"OperationalTimeZone({self.key!r})"

    def __str__(self) -> str:
        return self.key

    def __reduce__(self):
        return (OperationalTimeZone, (self.key,))


@lru_cache(maxsize=None)
def _time_zone(key: str) -> OperationalTimeZone:
    return OperationalTimeZone(key)


def operational_timezone() -> OperationalTimeZone:
    configured = (
        os.environ.get("OPERATIONAL_TIME_ZONE")
        or os.environ.get("TZ")
        or DEFAULT_OPERATIONAL_TIME_ZONE
    )
    try:
        return _time_zone(configured)
    except (ZoneInfoNotFoundError, ValueError):
        return _time_zone(DEFAULT_OPERATIONAL_TIME_ZONE)


def operational_now() -> datetime:
    return datetime.now(operational_timezone())


def operational_today() -> date:
    return operational_now().date()


def to_operational(value: datetime) -> datetime:
    """Aware instants are shown in operational time; naive values are already local."""
    if value.tzinfo is None:
        return value
    return value.astimezone(operational_timezone())
