import {
  formatOperationalParts,
  operationalDateTime,
  operationalDayRangeUtc,
  operationalLocalDate,
  operationalTimeZone,
  operationalUsDateTimeText,
} from './operational-time';

describe('operational time', () => {
  const originalOperationalTimeZone = process.env.OPERATIONAL_TIME_ZONE;
  const originalTz = process.env.TZ;

  afterEach(() => {
    restoreEnv('OPERATIONAL_TIME_ZONE', originalOperationalTimeZone);
    restoreEnv('TZ', originalTz);
  });

  it('formats the POD default printed time as MM/DD/YYYY HH:mm MDT, permanent UTC-6', () => {
    process.env.OPERATIONAL_TIME_ZONE = 'America/Edmonton';
    delete process.env.TZ;

    expect(
      operationalUsDateTimeText(new Date('2026-12-15T16:30:00.000Z')),
    ).toBe('12/15/2026 10:30 MDT');
    expect(
      operationalUsDateTimeText(new Date('2027-01-02T05:05:00.000Z')),
    ).toBe('01/01/2027 23:05 MDT');
    expect(
      operationalUsDateTimeText(new Date('2026-07-01T00:00:00.000Z')),
    ).toBe('06/30/2026 18:00 MDT');
  });

  it('uses the configured IANA timezone with daylight saving rules', () => {
    process.env.OPERATIONAL_TIME_ZONE = 'America/Edmonton';
    delete process.env.TZ;

    expect(operationalLocalDate(new Date('2026-06-28T05:30:00.000Z'))).toBe(
      '2026-06-27',
    );
    expect(operationalLocalDate(new Date('2026-01-28T06:30:00.000Z'))).toBe(
      '2026-01-27',
    );
    expect(operationalDateTime(new Date('2026-06-28T05:30:00.000Z'))).toBe(
      '2026-06-27 23:30:00 MDT',
    );
    expect(operationalDateTime(new Date('2026-01-28T06:30:00.000Z'))).toBe(
      '2026-01-27 23:30:00 MST',
    );
  });

  it('keeps Edmonton on MDT (UTC-6) permanently from November 2026', () => {
    process.env.OPERATIONAL_TIME_ZONE = 'America/Edmonton';
    delete process.env.TZ;

    expect(operationalDateTime(new Date('2026-11-01T07:30:00.000Z'))).toBe(
      '2026-11-01 01:30:00 MDT',
    );
    expect(operationalDateTime(new Date('2026-11-01T08:30:00.000Z'))).toBe(
      '2026-11-01 02:30:00 MDT',
    );
    expect(operationalDateTime(new Date('2026-12-15T12:00:00.000Z'))).toBe(
      '2026-12-15 06:00:00 MDT',
    );
    expect(operationalDateTime(new Date('2030-01-15T05:30:00.000Z'))).toBe(
      '2030-01-14 23:30:00 MDT',
    );
    expect(operationalLocalDate(new Date('2027-01-01T05:59:59.000Z'))).toBe(
      '2026-12-31',
    );
    expect(operationalLocalDate(new Date('2027-01-01T06:00:00.000Z'))).toBe(
      '2027-01-01',
    );
  });

  it('does not read post-November-2026 Edmonton offsets from the runtime tz data', () => {
    const RealDateTimeFormat = Intl.DateTimeFormat;
    const cutoff = Date.parse('2026-11-01T06:00:00.000Z');
    const spy = jest
      .spyOn(Intl, 'DateTimeFormat')
      .mockImplementation((locale, options) => {
        const real = new RealDateTimeFormat(locale, options);
        if (options?.timeZone !== 'America/Edmonton') return real;
        // Simulate stale tz data (e.g. tzdata 2026a): it must never be asked
        // about an instant after the permanent-MDT cutoff.
        return {
          format: (date?: Date | number) => {
            if (Number(date) >= cutoff) throw new Error('stale tz data used');
            return real.format(date);
          },
          formatToParts: (date?: Date | number) => {
            if (Number(date) >= cutoff) throw new Error('stale tz data used');
            return real.formatToParts(date);
          },
          resolvedOptions: () => real.resolvedOptions(),
        } as Intl.DateTimeFormat;
      });
    try {
      expect(
        operationalDateTime(
          new Date('2026-12-15T12:00:00.000Z'),
          'America/Edmonton',
        ),
      ).toBe('2026-12-15 06:00:00 MDT');
      expect(
        operationalDayRangeUtc(
          new Date('2026-12-15T12:00:00.000Z'),
          'America/Edmonton',
        ),
      ).toEqual({
        gte: new Date('2026-12-15T06:00:00.000Z'),
        lt: new Date('2026-12-16T06:00:00.000Z'),
      });
      const zhName = formatOperationalParts(
        new Date('2027-02-01T12:00:00.000Z'),
        'America/Edmonton',
        'zh-CN',
        { hour: '2-digit', timeZoneName: 'short' },
      ).find((part) => part.type === 'timeZoneName')?.value;
      expect(zhName).toBe(
        new RealDateTimeFormat('zh-CN', {
          hour: '2-digit',
          timeZone: 'America/Edmonton',
          timeZoneName: 'short',
        })
          .formatToParts(new Date('2026-07-01T18:00:00.000Z'))
          .find((part) => part.type === 'timeZoneName')?.value,
      );
    } finally {
      spy.mockRestore();
    }
  });

  it('leaves other configured time zones on their IANA rules', () => {
    expect(
      operationalDateTime(
        new Date('2026-12-15T12:00:00.000Z'),
        'America/Toronto',
      ),
    ).toBe('2026-12-15 07:00:00 EST');
  });

  it('falls back to America/Edmonton when the configured timezone is invalid', () => {
    process.env.OPERATIONAL_TIME_ZONE = 'Bad/Timezone';
    delete process.env.TZ;

    expect(operationalTimeZone()).toBe('America/Edmonton');
  });

  it('builds due-today UTC boundaries from the operational timezone across DST', () => {
    expect(
      operationalDayRangeUtc(
        new Date('2026-07-23T18:00:00.000Z'),
        'America/Edmonton',
      ),
    ).toEqual({
      gte: new Date('2026-07-23T06:00:00.000Z'),
      lt: new Date('2026-07-24T06:00:00.000Z'),
    });
    expect(
      operationalDayRangeUtc(
        new Date('2026-01-23T18:00:00.000Z'),
        'America/Edmonton',
      ),
    ).toEqual({
      gte: new Date('2026-01-23T07:00:00.000Z'),
      lt: new Date('2026-01-24T07:00:00.000Z'),
    });
    expect(
      operationalDayRangeUtc(
        new Date('2026-11-01T12:00:00.000Z'),
        'America/Edmonton',
      ),
    ).toEqual({
      gte: new Date('2026-11-01T06:00:00.000Z'),
      lt: new Date('2026-11-02T06:00:00.000Z'),
    });
  });
});

function restoreEnv(key: string, value: string | undefined): void {
  if (value === undefined) {
    delete process.env[key];
    return;
  }

  process.env[key] = value;
}
