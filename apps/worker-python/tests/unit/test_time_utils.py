from __future__ import annotations

from datetime import datetime, timedelta, timezone

from worker_python.time_utils import operational_timezone, to_operational


def test_operational_timezone_uses_dynamic_daylight_saving_rules(monkeypatch) -> None:
    monkeypatch.setenv("OPERATIONAL_TIME_ZONE", "America/Edmonton")
    monkeypatch.delenv("TZ", raising=False)
    time_zone = operational_timezone()

    summer = datetime(2026, 6, 28, 5, 30, tzinfo=timezone.utc).astimezone(time_zone)
    winter = datetime(2026, 1, 28, 6, 30, tzinfo=timezone.utc).astimezone(time_zone)

    assert summer.date().isoformat() == "2026-06-27"
    assert summer.tzname() == "MDT"
    assert winter.date().isoformat() == "2026-01-27"
    assert winter.tzname() == "MST"


def test_operational_timezone_falls_back_to_edmonton(monkeypatch) -> None:
    monkeypatch.setenv("OPERATIONAL_TIME_ZONE", "Bad/Timezone")
    monkeypatch.delenv("TZ", raising=False)

    assert operational_timezone().key == "America/Edmonton"


def test_operational_timezone_keeps_permanent_mdt_from_november_2026(monkeypatch) -> None:
    monkeypatch.setenv("OPERATIONAL_TIME_ZONE", "America/Edmonton")
    monkeypatch.delenv("TZ", raising=False)
    time_zone = operational_timezone()

    def local(*args: int) -> datetime:
        return datetime(*args, tzinfo=timezone.utc).astimezone(time_zone)

    # The old rules would have fallen back to MST at 2026-11-01 08:00Z.
    assert local(2026, 11, 1, 7, 30).isoformat() == "2026-11-01T01:30:00-06:00"
    assert local(2026, 11, 1, 8, 30).isoformat() == "2026-11-01T02:30:00-06:00"
    winter = local(2026, 12, 15, 12, 0)
    assert winter.isoformat() == "2026-12-15T06:00:00-06:00"
    assert winter.tzname() == "MDT"
    assert local(2030, 1, 15, 5, 30).isoformat() == "2030-01-14T23:30:00-06:00"
    assert local(2027, 1, 1, 5, 59).date().isoformat() == "2026-12-31"
    assert local(2027, 1, 1, 6, 0).date().isoformat() == "2027-01-01"

    # Local wall time to instant, without depending on the system tz data.
    assert datetime(2026, 12, 1, tzinfo=time_zone).astimezone(timezone.utc) == datetime(
        2026, 12, 1, 6, tzinfo=timezone.utc
    )
    assert datetime(2026, 11, 1, 1, 30, fold=1, tzinfo=time_zone).utcoffset() == timedelta(hours=-6)
    assert datetime(2026, 1, 1, tzinfo=time_zone).astimezone(timezone.utc) == datetime(
        2026, 1, 1, 7, tzinfo=timezone.utc
    )


def test_permanent_mdt_does_not_change_other_zones(monkeypatch) -> None:
    monkeypatch.setenv("OPERATIONAL_TIME_ZONE", "America/Toronto")
    monkeypatch.delenv("TZ", raising=False)

    winter = datetime(2026, 12, 15, 12, tzinfo=timezone.utc).astimezone(operational_timezone())
    assert winter.isoformat() == "2026-12-15T07:00:00-05:00"


def test_to_operational_converts_aware_values_only(monkeypatch) -> None:
    monkeypatch.setenv("OPERATIONAL_TIME_ZONE", "America/Edmonton")
    monkeypatch.delenv("TZ", raising=False)

    aware = datetime(2026, 12, 1, 3, 0, tzinfo=timezone.utc)
    assert to_operational(aware).strftime("%Y-%m") == "2026-11"
    naive = datetime(2026, 12, 1, 3, 0)
    assert to_operational(naive) is naive
