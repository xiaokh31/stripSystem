import {
  POD_ERROR_CODES,
  canonicalDecimal,
  defaultPallets,
  formatPodNumber,
  fulfillmentCenterAddressSnapshot,
  matchesFulfillmentCenter,
  normalizeSaveInput,
  normalizeVoidReason,
  palletCount,
  parseDateFilter,
  printedWeight,
  renderPayload,
  resolveLine,
  revisionTotals,
  revisionWarnings,
  type NormalizedLineInput,
  type PodSaveInput,
  type RevisionContainerDraft,
  type SourceLine,
} from './pod-rules';

// Synthetic boundary values only; real-fixture behaviour is covered by the
// pod-documents E2E with real unloading plans.
const base = (): PodSaveInput => ({
  fulfillmentCenterId: 'fc-1',
  isaId: '12345678901',
  appointmentAt: '2026-12-15T16:30:00.000Z',
  deliveryDateText: '',
  idempotencyKey: 'key-00000001',
  containers: [
    {
      containerId: 'c-1',
      lines: [{ containerLineId: 'l-1' }, { containerLineId: 'l-2' }],
    },
  ],
});

const codes = (input: PodSaveInput) =>
  normalizeSaveInput(input).errors.map((error) => error.code);

const source = (patch: Partial<SourceLine> = {}): SourceLine => ({
  id: 'l-1',
  lineNo: 3,
  fbaShipmentId: 'FBA0000TEST1',
  referenceNo: 'REF1',
  cartons: 10,
  weightKg: '18',
  shipmentWarningCodes: [],
  ...patch,
});

const noOverride = (
  patch: Partial<NormalizedLineInput> = {},
): NormalizedLineInput => ({
  containerLineId: 'l-1',
  overrideFbaShipmentId: undefined,
  overrideReferenceNo: null,
  overrideCartons: null,
  overrideWeightKg: null,
  ...patch,
});

describe('POD rules', () => {
  describe('normalizeSaveInput', () => {
    it('accepts a valid request and keeps the default printed time empty', () => {
      const { value, errors } = normalizeSaveInput(base());
      expect(errors).toEqual([]);
      expect(value).toMatchObject({
        isaId: '12345678901',
        deliveryDateText: null,
        idempotencyKey: 'key-00000001',
      });
      expect(value?.appointmentAt.toISOString()).toBe(
        '2026-12-15T16:30:00.000Z',
      );
    });

    it.each([
      ['12A', POD_ERROR_CODES.isaInvalid],
      ['', POD_ERROR_CODES.isaInvalid],
      ['1'.repeat(21), POD_ERROR_CODES.isaInvalid],
      [12345, POD_ERROR_CODES.isaInvalid],
    ])('rejects ISA %p', (isaId, code) => {
      expect(codes({ ...base(), isaId })).toEqual([code]);
    });

    it('accepts a 20-digit ISA with surrounding spaces', () => {
      expect(
        normalizeSaveInput({ ...base(), isaId: ` ${'9'.repeat(20)} ` }).value
          ?.isaId,
      ).toBe('9'.repeat(20));
    });

    it.each([
      '2026-12-15T10:30',
      '2026-12-15',
      'not-a-date',
      7,
      '2026-02-30T10:00:00Z',
    ])(
      'rejects appointment %p without an explicit offset or as an invalid date',
      (appointmentAt) => {
        expect(codes({ ...base(), appointmentAt })).toContain(
          POD_ERROR_CODES.appointmentInvalid,
        );
      },
    );

    it('limits the printed time text to 40 printable characters', () => {
      expect(codes({ ...base(), deliveryDateText: 'x'.repeat(40) })).toEqual(
        [],
      );
      expect(codes({ ...base(), deliveryDateText: 'x'.repeat(41) })).toEqual([
        POD_ERROR_CODES.deliveryTextInvalid,
      ]);
      expect(codes({ ...base(), deliveryDateText: 'a\u0007b' })).toEqual([
        POD_ERROR_CODES.deliveryTextInvalid,
      ]);
      expect(
        normalizeSaveInput({ ...base(), deliveryDateText: '  DEC 15 AM  ' })
          .value?.deliveryDateText,
      ).toBe('DEC 15 AM');
    });

    it('requires containers, selected lines, unique containers and unique lines', () => {
      expect(codes({ ...base(), containers: [] })).toEqual([
        POD_ERROR_CODES.containersRequired,
      ]);
      expect(
        codes({ ...base(), containers: [{ containerId: 'c-1', lines: [] }] }),
      ).toEqual([POD_ERROR_CODES.containerNoSelectedLines]);
      const dup = base().containers[0];
      expect(
        codes({
          ...base(),
          containers: [dup, { ...dup, lines: [{ containerLineId: 'l-9' }] }],
        }),
      ).toEqual([POD_ERROR_CODES.containerAlreadyAdded]);
      expect(
        codes({
          ...base(),
          containers: [
            {
              containerId: 'c-1',
              lines: [{ containerLineId: 'l-1' }, { containerLineId: 'l-1' }],
            },
          ],
        }),
      ).toEqual([POD_ERROR_CODES.lineDuplicate]);
    });

    it.each([
      [{ overrideCartons: -1 }, POD_ERROR_CODES.cartonsInvalid],
      [{ overrideCartons: 1.5 }, POD_ERROR_CODES.cartonsInvalid],
      [{ overrideCartons: '3x' }, POD_ERROR_CODES.cartonsInvalid],
      [{ overrideCartons: 1_000_000 }, POD_ERROR_CODES.cartonsInvalid],
      [{ overrideWeightKg: '-2' }, POD_ERROR_CODES.weightInvalid],
      [{ overrideWeightKg: '1.2345' }, POD_ERROR_CODES.weightInvalid],
      [{ overrideWeightKg: 'abc' }, POD_ERROR_CODES.weightInvalid],
      [
        { overrideReferenceNo: 'R'.repeat(31) },
        POD_ERROR_CODES.referenceInvalid,
      ],
      [{ overrideFbaShipmentId: 5 }, POD_ERROR_CODES.shipmentIdInvalid],
    ])('rejects line override %p', (patch, code) => {
      const input = base();
      input.containers[0].lines[0] = { containerLineId: 'l-1', ...patch };
      expect(codes(input)).toEqual([code]);
    });

    it('accepts non-negative integers and decimals as strings or numbers', () => {
      const input = base();
      input.containers[0].palletOverride = '0';
      input.containers[0].lines[0] = {
        containerLineId: 'l-1',
        overrideCartons: '12',
        overrideWeightKg: 12.5,
        overrideFbaShipmentId: ' fba00x ',
      };
      const value = normalizeSaveInput(input).value!;
      expect(value.containers[0].palletOverride).toBe(0);
      expect(value.containers[0].lines[0]).toMatchObject({
        overrideCartons: 12,
        overrideWeightKg: '12.5',
        overrideFbaShipmentId: 'FBA00X',
      });
    });

    it.each([-1, 1.5, 10_000, 'x'])(
      'rejects pallet override %p',
      (palletOverride) => {
        const input = base();
        input.containers[0].palletOverride = palletOverride;
        expect(codes(input)).toEqual([POD_ERROR_CODES.palletCountInvalid]);
      },
    );

    it('rejects an idempotency key that is too short or has unsafe characters', () => {
      expect(codes({ ...base(), idempotencyKey: 'short' })).toEqual([
        POD_ERROR_CODES.idempotencyKeyInvalid,
      ]);
      expect(codes({ ...base(), idempotencyKey: 'has space here' })).toEqual([
        POD_ERROR_CODES.idempotencyKeyInvalid,
      ]);
    });

    it('rejects more than 1000 lines in total', () => {
      const lines = Array.from({ length: 1001 }, (_, i) => ({
        containerLineId: `l-${i}`,
      }));
      expect(
        codes({ ...base(), containers: [{ containerId: 'c-1', lines }] }),
      ).toEqual([POD_ERROR_CODES.tooManyLines]);
    });
  });

  describe('resolveLine', () => {
    it('uses source values without overrides and warns about missing Ref# and weight', () => {
      const { line, errors } = resolveLine(
        source({ referenceNo: null, weightKg: null }),
        noOverride(),
        'p',
      );
      expect(errors).toEqual([]);
      expect(line.override).toEqual({
        fbaShipmentId: null,
        referenceNo: null,
        cartons: null,
        weightKg: null,
      });
      expect(line.warnings.map((w) => w.code)).toEqual([
        'REFERENCE_MISSING',
        'WEIGHT_MISSING',
      ]);
    });

    it('marks a covered row of a merged weight as merged, not missing (FILE-UPLOAD-04)', () => {
      const merged = {
        field: 'weightKg',
        mergedFirstRow: 24,
        mergedLastRow: 26,
      };
      const covered = source({
        weightKg: null,
        shipmentWarnings: [{ code: 'MERGED_CELL_VALUE_SHARED', ...merged }],
      });
      expect(resolveLine(covered, noOverride(), 'p').line.warnings).toEqual([
        { code: 'MERGED_CELL_VALUE_SHARED', ...merged },
      ]);
      // Once the office enters the weight the hint is gone.
      expect(
        resolveLine(covered, noOverride({ overrideWeightKg: '5' }), 'p').line
          .warnings,
      ).toEqual([]);

      const anchor = source({
        weightKg: '864.31',
        shipmentWarnings: [{ code: 'MERGED_CELL_VALUE_TOTAL', ...merged }],
      });
      expect(resolveLine(anchor, noOverride(), 'p').line.warnings).toEqual([
        { code: 'MERGED_CELL_VALUE_TOTAL', ...merged },
      ]);
      expect(
        resolveLine(anchor, noOverride({ overrideWeightKg: '300' }), 'p').line
          .warnings,
      ).toEqual([]);

      // A weight that is simply empty still says "missing".
      expect(
        resolveLine(source({ weightKg: null }), noOverride(), 'p').line
          .warnings,
      ).toEqual([{ code: 'WEIGHT_MISSING' }]);
    });

    it('keeps a merged carton total on the anchor row until cartons are changed', () => {
      const merged = {
        code: 'MERGED_CELL_VALUE_TOTAL',
        field: 'cartons',
        mergedFirstRow: 5,
        mergedLastRow: 6,
      };
      const anchor = source({ cartons: 40, shipmentWarnings: [merged] });
      expect(resolveLine(anchor, noOverride(), 'p').line.warnings).toEqual([
        merged,
      ]);
      expect(
        resolveLine(anchor, noOverride({ overrideCartons: 20 }), 'p').line
          .warnings,
      ).toEqual([]);
    });

    it('stores overrides next to the source and drops an override equal to the source', () => {
      const { line } = resolveLine(
        source(),
        noOverride({
          overrideCartons: 12,
          overrideReferenceNo: 'REF1',
          overrideWeightKg: '18',
        }),
        'p',
      );
      expect(line.source).toEqual({
        fbaShipmentId: 'FBA0000TEST1',
        referenceNo: 'REF1',
        cartons: 10,
        weightKg: '18',
      });
      expect(line.override).toEqual({
        fbaShipmentId: null,
        referenceNo: null,
        cartons: 12,
        weightKg: null,
      });
      expect(line.cartons).toBe(12);
    });

    it('requires an FBA Shipment ID from the source or the override (rule 5)', () => {
      expect(
        resolveLine(source({ fbaShipmentId: null }), noOverride(), 'p').errors,
      ).toEqual([{ code: POD_ERROR_CODES.shipmentIdRequired, path: 'p' }]);
      expect(
        resolveLine(source(), noOverride({ overrideFbaShipmentId: '' }), 'p')
          .errors,
      ).toEqual([{ code: POD_ERROR_CODES.shipmentIdRequired, path: 'p' }]);
      const fixed = resolveLine(
        source({ fbaShipmentId: null, shipmentWarningCodes: ['FBA_MISSING'] }),
        noOverride({ overrideFbaShipmentId: 'FBA0000FIX' }),
        'p',
      );
      expect(fixed.errors).toEqual([]);
      expect(fixed.line.fbaShipmentId).toBe('FBA0000FIX');
      expect(fixed.line.warnings).toEqual([]);
    });

    it('keeps source FBA warnings (several IDs in one cell) until the FBA is overridden', () => {
      const multi = source({
        fbaShipmentId: 'FBA1 FBA2',
        shipmentWarningCodes: ['FBA_MULTIPLE_IN_CELL', 'REFERENCE_MISSING'],
      });
      expect(resolveLine(multi, noOverride(), 'p').line.warnings).toEqual([
        { code: 'FBA_MULTIPLE_IN_CELL' },
      ]);
      expect(
        resolveLine(multi, noOverride({ overrideFbaShipmentId: 'FBA1' }), 'p')
          .line.warnings,
      ).toEqual([]);
    });

    it('rejects an effective FBA longer than the printed cell and missing cartons', () => {
      expect(
        resolveLine(
          source({ fbaShipmentId: 'F'.repeat(31) }),
          noOverride(),
          'p',
        ).errors.map((e) => e.code),
      ).toEqual([POD_ERROR_CODES.shipmentIdInvalid]);
      expect(
        resolveLine(source({ cartons: null }), noOverride(), 'p').errors.map(
          (e) => e.code,
        ),
      ).toEqual([POD_ERROR_CODES.cartonsInvalid]);
      expect(
        resolveLine(
          source({ cartons: null }),
          noOverride({ overrideCartons: 4 }),
          'p',
        ).errors,
      ).toEqual([]);
    });
  });

  describe('pallets, totals, warnings and payload', () => {
    const draft = (): RevisionContainerDraft[] => [
      {
        containerId: 'c-1',
        containerNo: 'TEST0000001',
        systemPallets: 5,
        usedPallets: 2,
        palletOverride: null,
        lines: [
          resolveLine(source(), noOverride(), 'a').line,
          resolveLine(
            source({
              id: 'l-2',
              cartons: 7,
              weightKg: '1.255',
              referenceNo: null,
            }),
            noOverride({ containerLineId: 'l-2' }),
            'b',
          ).line,
        ],
      },
      {
        containerId: 'c-2',
        containerNo: 'TEST0000002',
        systemPallets: 1,
        usedPallets: 4,
        palletOverride: 3,
        lines: [
          resolveLine(
            source({ id: 'l-3', cartons: 0 }),
            noOverride({ containerLineId: 'l-3' }),
            'c',
          ).line,
        ],
      },
    ];

    it('defaults pallets to system minus used, floored at 0 (rule 7)', () => {
      expect(defaultPallets(5, 2)).toBe(3);
      expect(defaultPallets(1, 4)).toBe(0);
      expect(
        palletCount({ systemPallets: 1, usedPallets: 4, palletOverride: null }),
      ).toBe(0);
      expect(
        palletCount({ systemPallets: 1, usedPallets: 4, palletOverride: 3 }),
      ).toBe(3);
    });

    it('computes totals from the selected lines and pallet counts (rule 11)', () => {
      expect(revisionTotals(draft())).toEqual({ pallets: 3 + 3, cartons: 17 });
    });

    it('flattens line warnings with their container and line ids', () => {
      const containers = draft();
      containers[0].lines[0].warnings.push({
        code: 'POD_FBA_ON_OTHER_POD',
        podNumbers: ['POD-000001'],
      });
      expect(revisionWarnings(containers)).toEqual([
        {
          code: 'POD_FBA_ON_OTHER_POD',
          containerId: 'c-1',
          containerLineId: 'l-1',
          podNumbers: ['POD-000001'],
        },
        {
          code: 'REFERENCE_MISSING',
          containerId: 'c-1',
          containerLineId: 'l-2',
        },
      ]);
    });

    it('builds the schemaVersion 1 renderer payload with printed weights', () => {
      expect(
        renderPayload({
          fulfillmentCenterCode: 'TST1',
          fulfillmentCenterAddress: '1 Test Way T0T 0T0',
          isaId: '123',
          deliveryDateText: '12/15/2026 10:30 MDT',
          containers: draft(),
        }),
      ).toEqual({
        schemaVersion: 1,
        fulfillmentCenter: { code: 'TST1', address: '1 Test Way T0T 0T0' },
        isaId: '123',
        deliveryDateText: '12/15/2026 10:30 MDT',
        containers: [
          {
            containerNo: 'TEST0000001',
            palletCount: 3,
            lines: [
              {
                shipmentId: 'FBA0000TEST1',
                referenceNo: 'REF1',
                cartons: 10,
                weight: '18.00',
              },
              {
                shipmentId: 'FBA0000TEST1',
                referenceNo: null,
                cartons: 7,
                weight: '1.255',
              },
            ],
          },
          {
            containerNo: 'TEST0000002',
            palletCount: 3,
            lines: [
              {
                shipmentId: 'FBA0000TEST1',
                referenceNo: 'REF1',
                cartons: 0,
                weight: '18.00',
              },
            ],
          },
        ],
        totals: { pallets: 6, cartons: 17 },
      });
    });
  });

  describe('helpers', () => {
    it('matches the Fulfillment Center code trimmed and upper-cased (rule 3)', () => {
      expect(matchesFulfillmentCenter(' yeg2 ', 'YEG2')).toBe(true);
      expect(matchesFulfillmentCenter('CA-YEG2', 'YEG2')).toBe(false);
      expect(matchesFulfillmentCenter('UPS', 'YEG2')).toBe(false);
      expect(matchesFulfillmentCenter(null, 'YEG2')).toBe(false);
    });

    it('formats decimals, weights, POD numbers and the address snapshot', () => {
      expect(canonicalDecimal('12.500')).toBe('12.5');
      expect(canonicalDecimal('7.000')).toBe('7');
      expect(canonicalDecimal('0.000')).toBe('0');
      expect(printedWeight('18')).toBe('18.00');
      expect(printedWeight('2.5')).toBe('2.50');
      expect(printedWeight('2.505')).toBe('2.505');
      expect(printedWeight(null)).toBeNull();
      expect(formatPodNumber(42)).toBe('POD-000042');
      expect(formatPodNumber(1234567)).toBe('POD-1234567');
      expect(
        fulfillmentCenterAddressSnapshot('TST1, 1 Test Way T0T 0T0', 'TST1'),
      ).toBe('1 Test Way T0T 0T0');
    });

    it('requires a void reason of at most 500 characters', () => {
      expect(normalizeVoidReason('  ')).toBeNull();
      expect(normalizeVoidReason(undefined)).toBeNull();
      expect(normalizeVoidReason(' Truck  cancelled ')).toBe('Truck cancelled');
      expect(normalizeVoidReason('x'.repeat(501))).toBe(false);
    });

    it('parses operational date filters strictly', () => {
      expect(parseDateFilter(undefined)).toBeNull();
      expect(parseDateFilter('2026-12-15')).toEqual({
        year: 2026,
        month: 12,
        day: 15,
      });
      expect(parseDateFilter('2026-13-01')).toBe(false);
      expect(parseDateFilter('2026-02-30')).toBe(false);
      expect(parseDateFilter('15/12/2026')).toBe(false);
    });
  });
});
