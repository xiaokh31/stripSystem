/**
 * AMZ-POD-05 POD rules. Pure functions so the request validation, the pallet
 * default, the totals, the warnings snapshot and the renderer payload are unit
 * tested without a database. Every failure is a stable code; no sentence and
 * no business value is ever returned as text.
 */

export const POD_ERROR_CODES = {
  fcNotFound: 'POD_FC_NOT_FOUND',
  fcInactive: 'POD_FC_INACTIVE',
  fcLocked: 'POD_FC_LOCKED',
  containerNotFound: 'POD_CONTAINER_NOT_FOUND',
  containerNoLinesForFc: 'POD_CONTAINER_NO_LINES_FOR_FC',
  containerNotUnloaded: 'POD_CONTAINER_NOT_UNLOADED',
  containerAlreadyAdded: 'POD_CONTAINER_ALREADY_ADDED',
  containersRequired: 'POD_CONTAINERS_REQUIRED',
  containerNoSelectedLines: 'POD_CONTAINER_NO_SELECTED_LINES',
  tooManyLines: 'POD_TOO_MANY_LINES',
  lineNotInContainerFc: 'POD_LINE_NOT_IN_CONTAINER_FC',
  lineDuplicate: 'POD_LINE_DUPLICATE',
  shipmentIdRequired: 'POD_LINE_SHIPMENT_ID_REQUIRED',
  shipmentIdInvalid: 'POD_LINE_SHIPMENT_ID_INVALID',
  referenceInvalid: 'POD_LINE_REFERENCE_INVALID',
  cartonsInvalid: 'POD_LINE_CARTONS_INVALID',
  weightInvalid: 'POD_LINE_WEIGHT_INVALID',
  palletCountInvalid: 'POD_PALLET_COUNT_INVALID',
  isaInvalid: 'POD_ISA_INVALID',
  appointmentInvalid: 'POD_APPOINTMENT_INVALID',
  deliveryTextInvalid: 'POD_DELIVERY_TEXT_INVALID',
  idempotencyKeyInvalid: 'POD_IDEMPOTENCY_KEY_INVALID',
  idempotencyKeyReused: 'POD_IDEMPOTENCY_KEY_REUSED',
  expectedRevisionInvalid: 'POD_EXPECTED_REVISION_INVALID',
  notFound: 'POD_NOT_FOUND',
  revisionNotFound: 'POD_REVISION_NOT_FOUND',
  revisionConflict: 'POD_REVISION_CONFLICT',
  voided: 'POD_VOIDED',
  voidReasonRequired: 'POD_VOID_REASON_REQUIRED',
  voidReasonInvalid: 'POD_VOID_REASON_INVALID',
  revisionNotGenerated: 'POD_REVISION_NOT_GENERATED',
  fileMissing: 'POD_FILE_MISSING',
  filterInvalid: 'POD_FILTER_INVALID',
  generationWorkerFailed: 'POD_GENERATION_WORKER_FAILED',
  generationStorageFailed: 'POD_GENERATION_STORAGE_FAILED',
} as const;

export const POD_WARNING_CODES = {
  fbaOnOtherPod: 'POD_FBA_ON_OTHER_POD',
  referenceMissing: 'REFERENCE_MISSING',
  weightMissing: 'WEIGHT_MISSING',
  // FILE-UPLOAD-04: a merged quantity cell of the source list.
  mergedValueShared: 'MERGED_CELL_VALUE_SHARED',
  mergedValueTotal: 'MERGED_CELL_VALUE_TOTAL',
} as const;

/** Source shipment warnings that stay relevant while the FBA is not overridden. */
const SOURCE_FBA_WARNING_CODES = new Set([
  'FBA_MISSING',
  'FBA_MULTIPLE_IN_CELL',
  'FBA_TEXT_TRIMMED',
  'FBA_FORMAT_INVALID',
]);

/** Renderer payload bounds (worker `pod/payload.py`, schemaVersion 1). */
export const POD_LIMITS = {
  maxContainers: 200,
  maxLines: 1000,
  maxCartons: 999_999,
  maxPallets: 9_999,
  shipmentIdMax: 30,
  referenceMax: 30,
  deliveryTextMax: 40,
  isaMaxDigits: 20,
  voidReasonMax: 500,
} as const;

export const POD_RENDER_SCHEMA_VERSION = 1;

const ISA_PATTERN = /^[0-9]{1,20}$/;
const ISO_INSTANT_PATTERN =
  /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(?::\d{2}(?:\.\d{1,3})?)?(?:Z|[+-]\d{2}:\d{2})$/;
const IDEMPOTENCY_KEY_PATTERN = /^[A-Za-z0-9._:-]{8,128}$/;
const WEIGHT_PATTERN = /^(?:0|[1-9]\d{0,8})(?:\.\d{1,3})?$/;
// eslint-disable-next-line no-control-regex
const CONTROL_CHARACTERS = /[\u0000-\u001f\u007f]/;

export interface PodValidationError {
  code: string;
  path: string;
}

export interface PodLineInput {
  containerLineId: string;
  overrideFbaShipmentId?: unknown;
  overrideReferenceNo?: unknown;
  overrideCartons?: unknown;
  overrideWeightKg?: unknown;
}

export interface PodContainerInput {
  containerId: string;
  palletOverride?: unknown;
  lines: PodLineInput[];
}

export interface PodSaveInput {
  fulfillmentCenterId: string;
  isaId: unknown;
  appointmentAt: unknown;
  deliveryDateText?: unknown;
  idempotencyKey: unknown;
  containers: PodContainerInput[];
}

export interface NormalizedLineInput {
  containerLineId: string;
  /** undefined: no override; string (possibly empty): explicit override. */
  overrideFbaShipmentId: string | undefined;
  overrideReferenceNo: string | null;
  overrideCartons: number | null;
  /** Canonical decimal string, or null when not overridden. */
  overrideWeightKg: string | null;
}

export interface NormalizedContainerInput {
  containerId: string;
  palletOverride: number | null;
  lines: NormalizedLineInput[];
}

export interface NormalizedSaveInput {
  fulfillmentCenterId: string;
  isaId: string;
  appointmentAt: Date;
  /** null: build the default text from appointmentAt. */
  deliveryDateText: string | null;
  idempotencyKey: string;
  containers: NormalizedContainerInput[];
}

/**
 * Request-only validation (no database). Collects every error in order; the
 * caller throws with the first code and the full list in details.
 */
export function normalizeSaveInput(input: PodSaveInput): {
  value: NormalizedSaveInput | null;
  errors: PodValidationError[];
} {
  const errors: PodValidationError[] = [];
  const isaId = typeof input.isaId === 'string' ? input.isaId.trim() : '';
  if (!ISA_PATTERN.test(isaId)) {
    errors.push({ code: POD_ERROR_CODES.isaInvalid, path: 'isaId' });
  }
  const appointmentAt = parseIsoInstant(input.appointmentAt);
  if (!appointmentAt) {
    errors.push({
      code: POD_ERROR_CODES.appointmentInvalid,
      path: 'appointmentAt',
    });
  }
  const deliveryDateText = normalizeDeliveryText(input.deliveryDateText);
  if (deliveryDateText === false) {
    errors.push({
      code: POD_ERROR_CODES.deliveryTextInvalid,
      path: 'deliveryDateText',
    });
  }
  const idempotencyKey =
    typeof input.idempotencyKey === 'string' ? input.idempotencyKey.trim() : '';
  if (!IDEMPOTENCY_KEY_PATTERN.test(idempotencyKey)) {
    errors.push({
      code: POD_ERROR_CODES.idempotencyKeyInvalid,
      path: 'idempotencyKey',
    });
  }

  const containers: NormalizedContainerInput[] = [];
  if (!Array.isArray(input.containers) || input.containers.length === 0) {
    errors.push({
      code: POD_ERROR_CODES.containersRequired,
      path: 'containers',
    });
  } else if (input.containers.length > POD_LIMITS.maxContainers) {
    errors.push({ code: POD_ERROR_CODES.tooManyLines, path: 'containers' });
  } else {
    const seenContainers = new Set<string>();
    const seenLines = new Set<string>();
    let lineCount = 0;
    input.containers.forEach((container, ci) => {
      const path = `containers.${ci}`;
      if (seenContainers.has(container.containerId)) {
        errors.push({
          code: POD_ERROR_CODES.containerAlreadyAdded,
          path: `${path}.containerId`,
        });
      }
      seenContainers.add(container.containerId);
      const palletOverride = optionalInteger(
        container.palletOverride,
        POD_LIMITS.maxPallets,
      );
      if (palletOverride === false) {
        errors.push({
          code: POD_ERROR_CODES.palletCountInvalid,
          path: `${path}.palletOverride`,
        });
      }
      const lines: NormalizedLineInput[] = [];
      if (!Array.isArray(container.lines) || container.lines.length === 0) {
        errors.push({
          code: POD_ERROR_CODES.containerNoSelectedLines,
          path: `${path}.lines`,
        });
      } else {
        container.lines.forEach((line, li) => {
          const linePath = `${path}.lines.${li}`;
          lineCount += 1;
          if (seenLines.has(line.containerLineId)) {
            errors.push({
              code: POD_ERROR_CODES.lineDuplicate,
              path: `${linePath}.containerLineId`,
            });
          }
          seenLines.add(line.containerLineId);
          const normalized = normalizeLineOverrides(line, linePath, errors);
          lines.push(normalized);
        });
      }
      containers.push({
        containerId: container.containerId,
        palletOverride: palletOverride === false ? null : palletOverride,
        lines,
      });
    });
    if (lineCount > POD_LIMITS.maxLines) {
      errors.push({ code: POD_ERROR_CODES.tooManyLines, path: 'containers' });
    }
  }

  if (errors.length > 0 || !appointmentAt || deliveryDateText === false) {
    return { value: null, errors };
  }
  return {
    value: {
      fulfillmentCenterId: input.fulfillmentCenterId,
      isaId,
      appointmentAt,
      deliveryDateText,
      idempotencyKey,
      containers,
    },
    errors,
  };
}

function normalizeLineOverrides(
  line: PodLineInput,
  path: string,
  errors: PodValidationError[],
): NormalizedLineInput {
  let overrideFbaShipmentId: string | undefined;
  if (
    line.overrideFbaShipmentId !== undefined &&
    line.overrideFbaShipmentId !== null
  ) {
    if (typeof line.overrideFbaShipmentId !== 'string') {
      errors.push({
        code: POD_ERROR_CODES.shipmentIdInvalid,
        path: `${path}.overrideFbaShipmentId`,
      });
    } else {
      overrideFbaShipmentId = line.overrideFbaShipmentId
        .replace(/\s+/gu, ' ')
        .trim()
        .toUpperCase();
    }
  }

  let overrideReferenceNo: string | null = null;
  if (
    line.overrideReferenceNo !== undefined &&
    line.overrideReferenceNo !== null
  ) {
    const value =
      typeof line.overrideReferenceNo === 'string'
        ? line.overrideReferenceNo.replace(/\s+/gu, ' ').trim()
        : null;
    if (
      value === null ||
      value.length > POD_LIMITS.referenceMax ||
      CONTROL_CHARACTERS.test(value)
    ) {
      errors.push({
        code: POD_ERROR_CODES.referenceInvalid,
        path: `${path}.overrideReferenceNo`,
      });
    } else if (value) {
      overrideReferenceNo = value;
    }
  }

  const cartons = optionalInteger(line.overrideCartons, POD_LIMITS.maxCartons);
  if (cartons === false) {
    errors.push({
      code: POD_ERROR_CODES.cartonsInvalid,
      path: `${path}.overrideCartons`,
    });
  }

  const weight = optionalWeight(line.overrideWeightKg);
  if (weight === false) {
    errors.push({
      code: POD_ERROR_CODES.weightInvalid,
      path: `${path}.overrideWeightKg`,
    });
  }

  return {
    containerLineId: line.containerLineId,
    overrideFbaShipmentId,
    overrideReferenceNo,
    overrideCartons: cartons === false ? null : cartons,
    overrideWeightKg: weight === false ? null : weight,
  };
}

function parseIsoInstant(value: unknown): Date | null {
  if (typeof value !== 'string' || !ISO_INSTANT_PATTERN.test(value.trim())) {
    return null;
  }
  const text = value.trim();
  const [year, month, day] = text.slice(0, 10).split('-').map(Number);
  const hour = Number(text.slice(11, 13));
  const minute = Number(text.slice(14, 16));
  const calendar = new Date(Date.UTC(year, month - 1, day));
  if (
    calendar.getUTCFullYear() !== year ||
    calendar.getUTCMonth() !== month - 1 ||
    calendar.getUTCDate() !== day ||
    hour > 23 ||
    minute > 59
  ) {
    return null;
  }
  const date = new Date(text);
  return Number.isNaN(date.getTime()) ? null : date;
}

/** null: use the default; false: invalid. */
function normalizeDeliveryText(value: unknown): string | null | false {
  if (value === undefined || value === null) {
    return null;
  }
  if (typeof value !== 'string') {
    return false;
  }
  const text = value.trim();
  if (!text) {
    return null;
  }
  return text.length <= POD_LIMITS.deliveryTextMax &&
    !CONTROL_CHARACTERS.test(text)
    ? text
    : false;
}

/** null: absent; false: invalid; otherwise a non-negative integer. */
function optionalInteger(value: unknown, max: number): number | null | false {
  if (value === undefined || value === null || value === '') {
    return null;
  }
  const number =
    typeof value === 'number'
      ? value
      : typeof value === 'string' && /^\d+$/.test(value.trim())
        ? Number(value.trim())
        : Number.NaN;
  return Number.isInteger(number) && number >= 0 && number <= max
    ? number
    : false;
}

/** null: absent; false: invalid; otherwise a canonical decimal string. */
function optionalWeight(value: unknown): string | null | false {
  if (value === undefined || value === null || value === '') {
    return null;
  }
  const text =
    typeof value === 'number' && Number.isFinite(value)
      ? String(value)
      : typeof value === 'string'
        ? value.trim()
        : '';
  if (!text) {
    return null;
  }
  return WEIGHT_PATTERN.test(text) ? canonicalDecimal(text) : false;
}

/** `12.50` → `12.5`, `7.000` → `7`. */
export function canonicalDecimal(text: string): string {
  if (!text.includes('.')) {
    return text;
  }
  const trimmed = text.replace(/0+$/u, '').replace(/\.$/u, '');
  return trimmed || '0';
}

/**
 * Printed weight: two decimals like the template (`18.00`), three when the
 * kilogram value has a third decimal. Null stays null (blank cell).
 */
export function printedWeight(weightKg: string | null): string | null {
  if (weightKg === null) {
    return null;
  }
  const [whole, fraction = ''] = canonicalDecimal(weightKg).split('.');
  return fraction.length > 2
    ? `${whole}.${fraction}`
    : `${whole}.${fraction.padEnd(2, '0')}`;
}

/** Rule 3: destination code trimmed and upper-cased equals the FC code. */
export function matchesFulfillmentCenter(
  destinationCode: string | null | undefined,
  fcCode: string,
): boolean {
  return (destinationCode ?? '').trim().toUpperCase() === fcCode;
}

/** Rule 7: max(0, system − used). */
export function defaultPallets(
  systemPallets: number,
  usedPallets: number,
): number {
  return Math.max(0, systemPallets - usedPallets);
}

export interface SourceLine {
  id: string;
  lineNo: number;
  fbaShipmentId: string | null;
  referenceNo: string | null;
  cartons: number | null;
  weightKg: string | null;
  shipmentWarningCodes: string[];
  /** Stored shipment warnings with their field and merged rows (FILE-UPLOAD-04). */
  shipmentWarnings?: PodLineWarning[];
}

export interface ResolvedLine {
  containerLineId: string;
  sourceLineNo: number;
  source: {
    fbaShipmentId: string | null;
    referenceNo: string | null;
    cartons: number | null;
    weightKg: string | null;
  };
  override: {
    fbaShipmentId: string | null;
    referenceNo: string | null;
    cartons: number | null;
    weightKg: string | null;
  };
  fbaShipmentId: string;
  referenceNo: string | null;
  cartons: number;
  weightKg: string | null;
  warnings: PodLineWarning[];
}

export interface PodLineWarning {
  code: string;
  field?: string;
  podNumbers?: string[];
  mergedFirstRow?: number;
  mergedLastRow?: number;
}

/** The source line's merged-cell warning for one field, if any. */
function mergedSourceWarning(
  source: SourceLine,
  code: string,
  field: string,
): PodLineWarning | null {
  return (
    source.shipmentWarnings?.find(
      (warning) => warning.code === code && warning.field === field,
    ) ?? null
  );
}

/**
 * Applies overrides to one source line. An override equal to the source value
 * is not stored (nothing changed). Returns validation errors for the effective
 * values (FBA required and printable bounds, cartons present).
 */
export function resolveLine(
  source: SourceLine,
  input: NormalizedLineInput,
  path: string,
): { line: ResolvedLine; errors: PodValidationError[] } {
  const errors: PodValidationError[] = [];
  const fbaOverridden =
    input.overrideFbaShipmentId !== undefined &&
    input.overrideFbaShipmentId !== source.fbaShipmentId;
  const fbaShipmentId = fbaOverridden
    ? (input.overrideFbaShipmentId as string)
    : (source.fbaShipmentId ?? '');
  if (!fbaShipmentId) {
    errors.push({ code: POD_ERROR_CODES.shipmentIdRequired, path });
  } else if (
    fbaShipmentId.length > POD_LIMITS.shipmentIdMax ||
    CONTROL_CHARACTERS.test(fbaShipmentId)
  ) {
    errors.push({ code: POD_ERROR_CODES.shipmentIdInvalid, path });
  }

  const referenceOverride =
    input.overrideReferenceNo !== null &&
    input.overrideReferenceNo !== source.referenceNo
      ? input.overrideReferenceNo
      : null;
  const referenceNo = referenceOverride ?? source.referenceNo;
  if (
    referenceNo !== null &&
    (referenceNo.length > POD_LIMITS.referenceMax ||
      CONTROL_CHARACTERS.test(referenceNo))
  ) {
    errors.push({ code: POD_ERROR_CODES.referenceInvalid, path });
  }

  const cartonsOverride =
    input.overrideCartons !== null && input.overrideCartons !== source.cartons
      ? input.overrideCartons
      : null;
  const cartons = cartonsOverride ?? source.cartons;
  if (cartons === null || cartons < 0 || cartons > POD_LIMITS.maxCartons) {
    errors.push({ code: POD_ERROR_CODES.cartonsInvalid, path });
  }

  const sourceWeight =
    source.weightKg === null ? null : canonicalDecimal(source.weightKg);
  const weightOverride =
    input.overrideWeightKg !== null && input.overrideWeightKg !== sourceWeight
      ? input.overrideWeightKg
      : null;
  const weightKg = weightOverride ?? sourceWeight;

  const warnings: PodLineWarning[] = [];
  if (!fbaOverridden) {
    for (const code of source.shipmentWarningCodes) {
      if (SOURCE_FBA_WARNING_CODES.has(code)) {
        warnings.push({ code });
      }
    }
  }
  if (referenceNo === null) {
    warnings.push({ code: POD_WARNING_CODES.referenceMissing });
  }
  // FILE-UPLOAD-04: a covered row of a merged weight is "merged with row N",
  // not missing; the anchor row keeps the total until the office changes it.
  const weightShared = mergedSourceWarning(
    source,
    POD_WARNING_CODES.mergedValueShared,
    'weightKg',
  );
  const weightTotal = mergedSourceWarning(
    source,
    POD_WARNING_CODES.mergedValueTotal,
    'weightKg',
  );
  if (weightKg === null) {
    warnings.push(weightShared ?? { code: POD_WARNING_CODES.weightMissing });
  } else if (weightOverride === null && weightTotal) {
    warnings.push(weightTotal);
  }
  const cartonsTotal = mergedSourceWarning(
    source,
    POD_WARNING_CODES.mergedValueTotal,
    'cartons',
  );
  if (cartonsOverride === null && cartonsTotal) {
    warnings.push(cartonsTotal);
  }

  return {
    line: {
      containerLineId: source.id,
      sourceLineNo: source.lineNo,
      source: {
        fbaShipmentId: source.fbaShipmentId,
        referenceNo: source.referenceNo,
        cartons: source.cartons,
        weightKg: sourceWeight,
      },
      override: {
        fbaShipmentId: fbaOverridden ? fbaShipmentId : null,
        referenceNo: referenceOverride,
        cartons: cartonsOverride,
        weightKg: weightOverride,
      },
      fbaShipmentId,
      referenceNo,
      cartons: cartons ?? 0,
      weightKg,
      warnings,
    },
    errors,
  };
}

export interface RevisionContainerDraft {
  containerId: string;
  containerNo: string;
  systemPallets: number;
  usedPallets: number;
  palletOverride: number | null;
  lines: ResolvedLine[];
}

export function palletCount(container: {
  systemPallets: number;
  usedPallets: number;
  palletOverride: number | null;
}): number {
  return (
    container.palletOverride ??
    defaultPallets(container.systemPallets, container.usedPallets)
  );
}

/** Rule 11: totals are computed by the backend from the saved revision. */
export function revisionTotals(containers: RevisionContainerDraft[]): {
  pallets: number;
  cartons: number;
} {
  return containers.reduce(
    (totals, container) => ({
      pallets: totals.pallets + palletCount(container),
      cartons:
        totals.cartons +
        container.lines.reduce((sum, line) => sum + line.cartons, 0),
    }),
    { pallets: 0, cartons: 0 },
  );
}

export interface RevisionWarning {
  code: string;
  containerId: string;
  containerLineId: string;
  podNumbers?: string[];
}

/** Flattened warnings snapshot stored on the revision. */
export function revisionWarnings(
  containers: RevisionContainerDraft[],
): RevisionWarning[] {
  return containers.flatMap((container) =>
    container.lines.flatMap((line) =>
      line.warnings.map((warning) => ({
        code: warning.code,
        containerId: container.containerId,
        containerLineId: line.containerLineId,
        ...(warning.podNumbers ? { podNumbers: warning.podNumbers } : {}),
      })),
    ),
  );
}

/** Renderer payload (worker `pod/payload.py`, schemaVersion 1). */
export function renderPayload(input: {
  fulfillmentCenterCode: string;
  fulfillmentCenterAddress: string;
  isaId: string;
  deliveryDateText: string;
  containers: RevisionContainerDraft[];
}): Record<string, unknown> {
  const totals = revisionTotals(input.containers);
  return {
    schemaVersion: POD_RENDER_SCHEMA_VERSION,
    fulfillmentCenter: {
      code: input.fulfillmentCenterCode,
      address: input.fulfillmentCenterAddress,
    },
    isaId: input.isaId,
    deliveryDateText: input.deliveryDateText,
    containers: input.containers.map((container) => ({
      containerNo: container.containerNo,
      palletCount: palletCount(container),
      lines: container.lines.map((line) => ({
        shipmentId: line.fbaShipmentId,
        referenceNo: line.referenceNo,
        cartons: line.cartons,
        weight: printedWeight(line.weightKg),
      })),
    })),
    totals,
  };
}

/** Address printed after `CODE, `: the FC address plus its postal code. */
export function fulfillmentCenterAddressSnapshot(
  printAddress: string,
  code: string,
): string {
  const prefix = `${code}, `;
  return printAddress.startsWith(prefix)
    ? printAddress.slice(prefix.length)
    : printAddress;
}

export function normalizeVoidReason(value: unknown): string | null | false {
  if (typeof value !== 'string') {
    return null;
  }
  const reason = value.replace(/\s+/gu, ' ').trim();
  if (!reason) {
    return null;
  }
  return reason.length <= POD_LIMITS.voidReasonMax ? reason : false;
}

export function formatPodNumber(sequence: number): string {
  return `POD-${String(sequence).padStart(6, '0')}`;
}

/** Operational calendar date filter `YYYY-MM-DD`. */
export function parseDateFilter(
  value: string | undefined,
): { year: number; month: number; day: number } | null | false {
  if (value === undefined || value === '') {
    return null;
  }
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(value.trim());
  if (!match) {
    return false;
  }
  const [year, month, day] = [
    Number(match[1]),
    Number(match[2]),
    Number(match[3]),
  ];
  const date = new Date(Date.UTC(year, month - 1, day));
  return date.getUTCFullYear() === year &&
    date.getUTCMonth() === month - 1 &&
    date.getUTCDate() === day
    ? { year, month, day }
    : false;
}
