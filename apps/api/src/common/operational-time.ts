const DEFAULT_OPERATIONAL_TIME_ZONE = 'America/Edmonton';

/**
 * Alberta stays on MDT (UTC-6) permanently from November 2026 (business decision
 * 2026-12-04, matching tzdata 2026e). Runtimes with older tz data (server images,
 * PostgreSQL, browsers, phones) would still fall back to MST, so this rule is applied
 * explicitly and Edmonton times never depend on the runtime's tz database version.
 * Before this instant every tz data version agrees, so history keeps the IANA rules.
 * Keep in sync with apps/web/src/lib/date-time.ts, the mobile app and the Python worker.
 */
export const PERMANENT_MDT_TIME_ZONE = 'America/Edmonton';
export const PERMANENT_MDT_FROM = new Date('2026-11-01T06:00:00.000Z');
const PERMANENT_MDT_OFFSET_MS = -6 * 60 * 60 * 1000;
const PERMANENT_MDT_REFERENCE = new Date('2026-07-01T18:00:00.000Z');

export function usesPermanentMdt(value: Date, timeZone: string): boolean {
  return (
    timeZone === PERMANENT_MDT_TIME_ZONE &&
    value.getTime() >= PERMANENT_MDT_FROM.getTime()
  );
}

/**
 * Intl.DateTimeFormat#formatToParts for the operational time zone with the
 * permanent-MDT rule applied. Use this instead of Intl with a timeZone option.
 */
export function formatOperationalParts(
  value: Date,
  timeZone: string,
  locale: string,
  options: Intl.DateTimeFormatOptions,
): Intl.DateTimeFormatPart[] {
  if (!usesPermanentMdt(value, timeZone)) {
    return new Intl.DateTimeFormat(locale, {
      ...options,
      timeZone,
    }).formatToParts(value);
  }
  const parts = new Intl.DateTimeFormat(locale, {
    ...options,
    timeZone: 'UTC',
  }).formatToParts(new Date(value.getTime() + PERMANENT_MDT_OFFSET_MS));
  if (!options.timeZoneName) {
    return parts;
  }
  const mdtName = new Intl.DateTimeFormat(locale, {
    ...options,
    timeZone,
  })
    .formatToParts(PERMANENT_MDT_REFERENCE)
    .find((part) => part.type === 'timeZoneName')?.value;
  return parts.map((part) =>
    part.type === 'timeZoneName' && mdtName
      ? { ...part, value: mdtName }
      : part,
  );
}

export function operationalLocalDate(
  value: Date = new Date(),
  timeZone = operationalTimeZone(),
): string {
  const values = operationalDateTimeParts(value, timeZone);

  return `${values.year}-${values.month}-${values.day}`;
}

export function operationalDateTime(
  value: Date = new Date(),
  timeZone = operationalTimeZone(),
): string {
  const values = operationalDateTimeParts(value, timeZone);

  return `${values.year}-${values.month}-${values.day} ${values.hour}:${values.minute}:${values.second} ${values.timeZoneName}`;
}

/**
 * US business text `MM/DD/YYYY HH:mm ZONE` in the operational time zone, for
 * example `12/15/2026 10:30 MDT`. Used as the default POD printed time.
 */
export function operationalUsDateTimeText(
  value: Date,
  timeZone = operationalTimeZone(),
): string {
  const values = operationalDateTimeParts(value, timeZone);

  return `${values.month}/${values.day}/${values.year} ${values.hour}:${values.minute} ${values.timeZoneName}`;
}

function operationalDateTimeParts(
  value: Date,
  timeZone: string,
): Record<string, string> {
  const parts = formatOperationalParts(value, timeZone, 'en-CA', {
    day: '2-digit',
    hour: '2-digit',
    hourCycle: 'h23',
    minute: '2-digit',
    month: '2-digit',
    second: '2-digit',
    timeZoneName: 'short',
    year: 'numeric',
  });

  return Object.fromEntries(
    parts
      .filter((part) => part.type !== 'literal')
      .map((part) => [part.type, part.value]),
  );
}

export function operationalTimeZone(): string {
  const configured =
    process.env.OPERATIONAL_TIME_ZONE ||
    process.env.TZ ||
    DEFAULT_OPERATIONAL_TIME_ZONE;

  return isValidTimeZone(configured)
    ? configured
    : DEFAULT_OPERATIONAL_TIME_ZONE;
}

export function operationalDayRangeUtc(
  value: Date = new Date(),
  timeZone = operationalTimeZone(),
): { gte: Date; lt: Date } {
  const localDate = operationalLocalDate(value, timeZone);
  const [year, month, day] = localDate.split('-').map(Number);
  const nextDate = new Date(Date.UTC(year, month - 1, day + 1));

  return {
    gte: zonedMidnightUtc(year, month, day, timeZone),
    lt: zonedMidnightUtc(
      nextDate.getUTCFullYear(),
      nextDate.getUTCMonth() + 1,
      nextDate.getUTCDate(),
      timeZone,
    ),
  };
}

export function operationalMonthRangeUtc(
  month: string,
  timeZone = operationalTimeZone(),
): { gte: Date; lt: Date } {
  if (!/^\d{4}-(0[1-9]|1[0-2])$/.test(month)) {
    throw new Error(`Invalid operational month: ${month}`);
  }
  const [year, monthNumber] = month.split('-').map(Number);
  const nextMonth = new Date(Date.UTC(year, monthNumber, 1));

  return {
    gte: zonedMidnightUtc(year, monthNumber, 1, timeZone),
    lt: zonedMidnightUtc(
      nextMonth.getUTCFullYear(),
      nextMonth.getUTCMonth() + 1,
      1,
      timeZone,
    ),
  };
}

export function operationalMonth(
  value: Date = new Date(),
  timeZone = operationalTimeZone(),
): string {
  return operationalLocalDate(value, timeZone).slice(0, 7);
}

export function zonedMidnightUtc(
  year: number,
  month: number,
  day: number,
  timeZone: string,
): Date {
  const desiredUtc = Date.UTC(year, month - 1, day);
  let candidate = new Date(desiredUtc);

  for (let attempt = 0; attempt < 3; attempt += 1) {
    const parts = operationalDateTimeParts(candidate, timeZone);
    const representedLocalTime = Date.UTC(
      Number(parts.year),
      Number(parts.month) - 1,
      Number(parts.day),
      Number(parts.hour),
      Number(parts.minute),
      Number(parts.second),
    );
    const corrected = new Date(
      candidate.getTime() + desiredUtc - representedLocalTime,
    );
    if (corrected.getTime() === candidate.getTime()) {
      return corrected;
    }
    candidate = corrected;
  }

  return candidate;
}

function isValidTimeZone(timeZone: string): boolean {
  try {
    new Intl.DateTimeFormat('en-CA', { timeZone }).format(new Date(0));
    return true;
  } catch {
    return false;
  }
}
