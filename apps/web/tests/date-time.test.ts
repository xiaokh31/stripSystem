import test from "node:test";
import assert from "node:assert/strict";
import {
  createOperationalDateTimeFormatter,
  createOperationalDateTimeFormatterCache,
  formatLocalizedOperationalDateTime,
  formatOperationalDateTime,
  OPERATIONAL_TIME_ZONE,
  operationalDateTimeLocalValue,
  operationalMonthValue,
  parseOperationalDateTimeInput,
  parseOperationalDateTimeLocal,
  resolveOperationalTimeZone,
} from "../src/lib/date-time";

test("operational timestamps use the same public time zone on server and client", () => {
  assert.equal(OPERATIONAL_TIME_ZONE, "America/Edmonton");
  assert.equal(
    formatOperationalDateTime("2026-07-13T09:29:26.000Z"),
    "2026-07-13 03:29:26 MDT",
  );
});

test("operational timestamps apply Edmonton daylight and standard time", () => {
  assert.equal(
    formatOperationalDateTime("2026-01-13T09:29:26.000Z"),
    "2026-01-13 02:29:26 MST",
  );
  assert.equal(
    formatOperationalDateTime("2026-07-13T09:29:26.000Z"),
    "2026-07-13 03:29:26 MDT",
  );
});

test("invalid dates remain visible for diagnosis", () => {
  assert.equal(formatOperationalDateTime("not-a-date"), "not-a-date");
});

test("operational time zone configuration falls back safely", () => {
  assert.equal(resolveOperationalTimeZone("America/Toronto"), "America/Toronto");
  assert.equal(resolveOperationalTimeZone("Invalid/Zone"), "America/Edmonton");
  assert.equal(resolveOperationalTimeZone(undefined), "America/Edmonton");
});

test("operational formatter is constructed once and reused across ticks", () => {
  let constructions = 0;
  const cache = createOperationalDateTimeFormatterCache((locale, options) => {
    constructions += 1;
    return new Intl.DateTimeFormat(locale, options);
  });

  const first = cache.get();
  first.formatToParts(new Date("2026-07-13T09:29:26.000Z"));
  first.formatToParts(new Date("2026-12-13T09:29:26.000Z"));
  const afterWarmUp = constructions;
  for (let tick = 0; tick < 60; tick += 1) {
    assert.equal(cache.get(), first);
    first.formatToParts(new Date(Date.parse("2026-12-13T09:29:26.000Z") + tick * 1000));
  }

  assert.equal(constructions, afterWarmUp);
  assert.equal(cache.constructionCount(), 1);
});

test("Edmonton stays on MDT (UTC-6) permanently from November 2026", () => {
  assert.equal(
    formatOperationalDateTime("2026-11-01T07:30:00.000Z"),
    "2026-11-01 01:30:00 MDT",
  );
  assert.equal(
    formatOperationalDateTime("2026-11-01T08:30:00.000Z"),
    "2026-11-01 02:30:00 MDT",
  );
  assert.equal(
    formatOperationalDateTime("2026-12-15T12:00:00.000Z"),
    "2026-12-15 06:00:00 MDT",
  );
  assert.equal(
    formatOperationalDateTime("2030-01-15T05:30:00.000Z"),
    "2030-01-14 23:30:00 MDT",
  );
  assert.equal(operationalMonthValue("2027-01-01T05:59:59.000Z"), "2026-12");
  assert.equal(operationalMonthValue("2027-01-01T06:00:00.000Z"), "2027-01");
});

test("server and browser render the same text even with stale tz data", () => {
  // Simulates a browser or phone whose tz data (e.g. 2026a) still falls back to
  // MST: such a formatter must never be asked about an instant after the cutoff.
  const cutoff = Date.parse("2026-11-01T06:00:00.000Z");
  const staleFactory = (locale: string, options: Intl.DateTimeFormatOptions) => {
    const real = new Intl.DateTimeFormat(locale, options);
    if (options.timeZone !== "America/Edmonton") return real;
    return {
      ...real,
      format: (date?: Date | number) => {
        if (Number(date) >= cutoff) throw new Error("stale tz data used");
        return real.format(date);
      },
      formatToParts: (date?: Date | number) => {
        if (Number(date) >= cutoff) throw new Error("stale tz data used");
        return real.formatToParts(date);
      },
    } as Intl.DateTimeFormat;
  };
  const stale = createOperationalDateTimeFormatter(
    "en-CA",
    { hour: "2-digit", hourCycle: "h23", minute: "2-digit", timeZoneName: "short" },
    "America/Edmonton",
    staleFactory,
  );
  const current = createOperationalDateTimeFormatter(
    "en-CA",
    { hour: "2-digit", hourCycle: "h23", minute: "2-digit", timeZoneName: "short" },
    "America/Edmonton",
  );
  for (const iso of [
    "2026-07-13T09:29:26.000Z",
    "2026-12-04T19:48:51.000Z",
    "2027-02-01T12:00:00.000Z",
  ]) {
    assert.equal(stale.format(new Date(iso)), current.format(new Date(iso)));
  }
  assert.equal(stale.format(new Date("2026-12-04T19:48:51.000Z")), "13:48 MDT");
});

test("localized operational times use the locale's MDT name after November 2026", () => {
  const summerZh = formatLocalizedOperationalDateTime(
    "2026-07-13T09:29:26.000Z",
    "zh-CN",
  );
  const winterZh = formatLocalizedOperationalDateTime(
    "2026-12-13T09:29:26.000Z",
    "zh-CN",
  );
  const zoneName = (text: string) => text.match(/(GMT|UTC)[^\s]*|M[DS]T/)?.[0];
  assert.equal(zoneName(winterZh), zoneName(summerZh));
  assert.match(
    formatLocalizedOperationalDateTime("2026-12-13T09:29:26.000Z", "en"),
    /03:29 MDT$/,
  );
});

test("datetime-local values are operational wall time, not the browser zone", () => {
  assert.equal(
    parseOperationalDateTimeLocal("2026-06-27T21:00")?.toISOString(),
    "2026-06-28T03:00:00.000Z",
  );
  assert.equal(
    parseOperationalDateTimeLocal("2026-12-04T13:48")?.toISOString(),
    "2026-12-04T19:48:00.000Z",
  );
  assert.equal(
    parseOperationalDateTimeLocal("2026-01-27T14:05")?.toISOString(),
    "2026-01-27T21:05:00.000Z",
  );
  assert.equal(parseOperationalDateTimeLocal("2026-02-30T10:00"), null);
  assert.equal(parseOperationalDateTimeLocal("not-a-date"), null);
  assert.equal(
    parseOperationalDateTimeInput("2026-06-04T17:10:00.000Z")?.toISOString(),
    "2026-06-04T17:10:00.000Z",
  );
  assert.equal(
    operationalDateTimeLocalValue("2026-12-04T19:48:51.000Z"),
    "2026-12-04T13:48",
  );
  assert.equal(operationalDateTimeLocalValue("bad"), "");
});
