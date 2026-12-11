const DEFAULT_OPERATIONAL_TIME_ZONE = "America/Edmonton";

/**
 * Alberta stays on MDT (UTC-6) permanently from November 2026 (business decision
 * 2026-12-04, matching tzdata 2026e). Browsers, warehouse PCs and phones with older
 * tz data would still fall back to MST, which shifts times by one hour and makes the
 * server-rendered and browser-rendered text disagree (React hydration error #418).
 * The rule is therefore applied explicitly, so the result never depends on the tz
 * data of the runtime. Before this instant every tz data version agrees, so history
 * keeps the IANA rules. Keep in sync with apps/api/src/common/operational-time.ts,
 * the mobile app and the Python worker.
 */
export const PERMANENT_MDT_TIME_ZONE = "America/Edmonton";
export const PERMANENT_MDT_FROM = new Date("2026-11-01T06:00:00.000Z");
const PERMANENT_MDT_OFFSET_MS = -6 * 60 * 60 * 1000;
const PERMANENT_MDT_REFERENCE = new Date("2026-07-01T18:00:00.000Z");

export const OPERATIONAL_TIME_ZONE = resolveOperationalTimeZone(
  process.env.NEXT_PUBLIC_OPERATIONAL_TIME_ZONE,
);
export const OPERATIONAL_TIME_ZONE_LABEL = OPERATIONAL_TIME_ZONE;
export const OPERATIONAL_TIME_ZONE_DESCRIPTION = OPERATIONAL_TIME_ZONE;

type DateTimeFormatterFactory = (
  locale: string,
  options: Intl.DateTimeFormatOptions,
) => Intl.DateTimeFormat;

const defaultFactory: DateTimeFormatterFactory = (locale, options) =>
  new Intl.DateTimeFormat(locale, options);

/**
 * Formats instants in an operational time zone with the permanent-MDT rule.
 * Use this instead of Intl.DateTimeFormat with a timeZone option.
 */
export interface OperationalDateTimeFormatter {
  format: (date: Date) => string;
  formatToParts: (date: Date) => Intl.DateTimeFormatPart[];
}

export function createOperationalDateTimeFormatter(
  locale: string,
  options: Intl.DateTimeFormatOptions,
  timeZone = OPERATIONAL_TIME_ZONE,
  factory: DateTimeFormatterFactory = defaultFactory,
): OperationalDateTimeFormatter {
  const zoned = factory(locale, { ...options, timeZone });
  let permanentMdt: Intl.DateTimeFormat | null = null;
  let mdtName: string | undefined;

  const formatToParts = (date: Date): Intl.DateTimeFormatPart[] => {
    if (!usesPermanentMdt(date, timeZone)) {
      return zoned.formatToParts(date);
    }
    if (!permanentMdt) {
      permanentMdt = factory(locale, { ...options, timeZone: "UTC" });
      mdtName = zoned
        .formatToParts(PERMANENT_MDT_REFERENCE)
        .find((part) => part.type === "timeZoneName")?.value;
    }
    const parts = permanentMdt.formatToParts(
      new Date(date.getTime() + PERMANENT_MDT_OFFSET_MS),
    );
    return parts.map((part) =>
      part.type === "timeZoneName" && mdtName
        ? { ...part, value: mdtName }
        : part,
    );
  };

  return {
    format: (date) =>
      formatToParts(date)
        .map((part) => part.value)
        .join(""),
    formatToParts,
  };
}

export function usesPermanentMdt(date: Date, timeZone: string): boolean {
  return (
    timeZone === PERMANENT_MDT_TIME_ZONE &&
    date.getTime() >= PERMANENT_MDT_FROM.getTime()
  );
}

interface OperationalDateTimeFormatterCache {
  constructionCount: () => number;
  get: () => OperationalDateTimeFormatter;
}

const operationalDateTimeFormatterCache =
  createOperationalDateTimeFormatterCache();
const localizedOperationalDateTimeFormatters = new Map<
  string,
  OperationalDateTimeFormatter
>();
let operationalPartsFormatter: OperationalDateTimeFormatter | null = null;

export function formatOperationalDateTime(value: string | Date): string {
  const date = parseDate(value);

  if (!date) {
    return String(value);
  }

  const values = partValues(
    operationalDateTimeFormatterCache.get().formatToParts(date),
  );

  return `${values.year}-${values.month}-${values.day} ${values.hour}:${values.minute}:${values.second} ${values.timeZoneName}`;
}

export function formatLocalizedOperationalDateTime(
  value: string | Date,
  locale: "en" | "zh-CN",
): string {
  const date = parseDate(value);
  if (!date) return String(value);

  let formatter = localizedOperationalDateTimeFormatters.get(locale);
  if (!formatter) {
    formatter = createOperationalDateTimeFormatter(
      locale === "en" ? "en-CA" : locale,
      {
        day: "2-digit",
        hour: "2-digit",
        hourCycle: "h23",
        minute: "2-digit",
        month: "short",
        timeZoneName: "short",
        year: "numeric",
      },
    );
    localizedOperationalDateTimeFormatters.set(locale, formatter);
  }
  return formatter.format(date);
}

/**
 * US business text `MM/DD/YYYY HH:mm ZONE` in operational time, for example
 * `12/15/2026 10:30 MDT`: the default POD printed time. Mirrors
 * `operationalUsDateTimeText` in apps/api/src/common/operational-time.ts.
 */
export function operationalUsDateTimeText(value: string | Date): string {
  const date = parseDate(value);
  if (!date) return "";
  const values = partValues(
    operationalDateTimeFormatterCache.get().formatToParts(date),
  );
  return `${values.month}/${values.day}/${values.year} ${values.hour}:${values.minute} ${values.timeZoneName}`;
}

export function operationalMonthValue(value: string | Date): string {
  const date = parseDate(value);
  if (!date) {
    throw new Error("Invalid operational date");
  }
  const values = operationalParts(date);
  return `${values.year}-${values.month}`;
}

/** Value for an `<input type="datetime-local">` showing the instant in operational time. */
export function operationalDateTimeLocalValue(value: string | Date): string {
  const date = parseDate(value);
  if (!date) return "";
  const values = operationalParts(date);
  return `${values.year}-${values.month}-${values.day}T${values.hour}:${values.minute}`;
}

/**
 * Reads an `<input type="datetime-local">` value as operational wall time, never as
 * the browser's own time zone. Returns null for an empty or malformed value.
 */
export function parseOperationalDateTimeLocal(
  value: string,
  timeZone = OPERATIONAL_TIME_ZONE,
): Date | null {
  const match =
    /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})(?::(\d{2}))?$/.exec(value.trim());
  if (!match) return null;
  const [year, month, day, hour, minute, second = "0"] = match
    .slice(1)
    .map((item) => item ?? "0");
  const desired = Date.UTC(
    Number(year),
    Number(month) - 1,
    Number(day),
    Number(hour),
    Number(minute),
    Number(second),
  );
  const check = new Date(desired);
  if (
    Number.isNaN(desired) ||
    check.getUTCMonth() !== Number(month) - 1 ||
    check.getUTCDate() !== Number(day)
  ) {
    return null;
  }
  return zonedWallTimeToUtc(desired, timeZone);
}

/**
 * Reads a form date-time value: a datetime-local value is operational wall time; a
 * full ISO timestamp with `Z` or an explicit offset is taken as is.
 */
export function parseOperationalDateTimeInput(value: string): Date | null {
  const trimmed = value.trim();
  if (/(Z|[+-]\d{2}:?\d{2})$/i.test(trimmed) && trimmed.includes("T")) {
    return parseDate(trimmed);
  }
  return parseOperationalDateTimeLocal(trimmed);
}

export function createOperationalDateTimeFormatterCache(
  factory: DateTimeFormatterFactory = defaultFactory,
  timeZone = OPERATIONAL_TIME_ZONE,
): OperationalDateTimeFormatterCache {
  let formatter: OperationalDateTimeFormatter | null = null;
  let constructionCount = 0;

  return {
    constructionCount: () => constructionCount,
    get() {
      if (!formatter) {
        formatter = createOperationalDateTimeFormatter(
          "en-CA",
          {
            day: "2-digit",
            hour: "2-digit",
            hourCycle: "h23",
            minute: "2-digit",
            month: "2-digit",
            second: "2-digit",
            timeZoneName: "short",
            year: "numeric",
          },
          timeZone,
          factory,
        );
        constructionCount += 1;
      }

      return formatter;
    },
  };
}

export function resolveOperationalTimeZone(
  configured: string | undefined,
): string {
  if (configured && isValidTimeZone(configured)) {
    return configured;
  }

  return DEFAULT_OPERATIONAL_TIME_ZONE;
}

function operationalParts(
  date: Date,
  timeZone = OPERATIONAL_TIME_ZONE,
): Record<string, string> {
  const formatter =
    timeZone === OPERATIONAL_TIME_ZONE
      ? (operationalPartsFormatter ??= numericFormatter(timeZone))
      : numericFormatter(timeZone);
  return partValues(formatter.formatToParts(date));
}

function numericFormatter(timeZone: string): OperationalDateTimeFormatter {
  return createOperationalDateTimeFormatter(
    "en-CA",
    {
      day: "2-digit",
      hour: "2-digit",
      hourCycle: "h23",
      minute: "2-digit",
      month: "2-digit",
      second: "2-digit",
      year: "numeric",
    },
    timeZone,
  );
}

function zonedWallTimeToUtc(desiredWallMs: number, timeZone: string): Date {
  let candidate = new Date(desiredWallMs);
  for (let attempt = 0; attempt < 3; attempt += 1) {
    const parts = operationalParts(candidate, timeZone);
    const represented = Date.UTC(
      Number(parts.year),
      Number(parts.month) - 1,
      Number(parts.day),
      Number(parts.hour),
      Number(parts.minute),
      Number(parts.second),
    );
    const corrected = new Date(candidate.getTime() + desiredWallMs - represented);
    if (corrected.getTime() === candidate.getTime()) return corrected;
    candidate = corrected;
  }
  return candidate;
}

function partValues(parts: Intl.DateTimeFormatPart[]): Record<string, string> {
  return Object.fromEntries(
    parts
      .filter((part) => part.type !== "literal")
      .map((part) => [part.type, part.value]),
  );
}

function isValidTimeZone(timeZone: string): boolean {
  try {
    new Intl.DateTimeFormat("en-CA", { timeZone }).format(new Date(0));
    return true;
  } catch {
    return false;
  }
}

function parseDate(value: string | Date): Date | null {
  const date = value instanceof Date ? value : new Date(value);

  if (Number.isNaN(date.getTime())) {
    return null;
  }

  return date;
}
