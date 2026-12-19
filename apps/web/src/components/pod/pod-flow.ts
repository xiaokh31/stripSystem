import type {
  PodCandidateLine,
  PodCandidatesResponse,
  PodContainerSelectionInput,
  PodLineSelectionInput,
  PodLineWarning,
  PodRevisionContainer,
  PodRevisionLine,
} from "@/lib/api-client";
import type { MessageKey } from "@/lib/i18n/catalog";
import {
  MERGED_CELL_VALUE_SHARED,
  MERGED_CELL_VALUE_TOTAL,
} from "../../lib/i18n/merged-cell-labels";

/**
 * AMZ-POD-06 POD composer rules. Pure functions so the Web behavior (override
 * detection, live warnings, display totals, save payload, idempotency) is unit
 * tested without a browser. The API stays authoritative: totals shown here are
 * for display only and the saved revision carries the server's totals.
 */

// ------------------------------------------------------------------ messages

const ERROR_KEYS: Record<string, MessageKey> = {
  FORBIDDEN: "Permission denied",
  POD_APPOINTMENT_INVALID: "i18n.pod.error.appointmentInvalid",
  POD_CONTAINERS_REQUIRED: "i18n.pod.error.containersRequired",
  POD_CONTAINER_ALREADY_ADDED: "i18n.pod.error.containerAlreadyAdded",
  POD_CONTAINER_NOT_FOUND: "i18n.pod.error.containerNotFound",
  POD_CONTAINER_NOT_UNLOADED: "i18n.pod.error.containerNotUnloaded",
  POD_CONTAINER_NO_LINES_FOR_FC: "i18n.pod.error.containerNoLinesForFc",
  POD_CONTAINER_NO_SELECTED_LINES: "i18n.pod.error.containerNoSelectedLines",
  POD_DELIVERY_TEXT_INVALID: "i18n.pod.error.deliveryTextInvalid",
  POD_EXPECTED_REVISION_INVALID: "i18n.pod.error.expectedRevisionInvalid",
  POD_FC_INACTIVE: "i18n.pod.error.fcInactive",
  POD_FC_LOCKED: "i18n.pod.error.fcLocked",
  POD_FC_NOT_FOUND: "i18n.pod.error.fcNotFound",
  POD_FILE_MISSING: "i18n.pod.error.fileMissing",
  POD_FILTER_INVALID: "i18n.pod.error.filterInvalid",
  POD_GENERATION_STORAGE_FAILED: "i18n.pod.error.generationStorageFailed",
  POD_GENERATION_WORKER_FAILED: "i18n.pod.error.generationWorkerFailed",
  POD_IDEMPOTENCY_KEY_INVALID: "i18n.pod.error.idempotencyKeyInvalid",
  POD_IDEMPOTENCY_KEY_REUSED: "i18n.pod.error.idempotencyKeyReused",
  POD_ISA_INVALID: "i18n.pod.error.isaInvalid",
  POD_LINE_CARTONS_INVALID: "i18n.pod.error.lineCartonsInvalid",
  POD_LINE_DUPLICATE: "i18n.pod.error.lineDuplicate",
  POD_LINE_NOT_IN_CONTAINER_FC: "i18n.pod.error.lineNotInContainerFc",
  POD_LINE_REFERENCE_INVALID: "i18n.pod.error.lineReferenceInvalid",
  POD_LINE_SHIPMENT_ID_INVALID: "i18n.pod.error.lineShipmentIdInvalid",
  POD_LINE_SHIPMENT_ID_REQUIRED: "i18n.pod.error.lineShipmentIdRequired",
  POD_LINE_WEIGHT_INVALID: "i18n.pod.error.lineWeightInvalid",
  POD_NOT_FOUND: "i18n.pod.error.notFound",
  POD_PALLET_COUNT_INVALID: "i18n.pod.error.palletCountInvalid",
  POD_RENDER_BARCODE_FAILED: "i18n.pod.error.renderFailed",
  POD_RENDER_EXIT_CODE: "i18n.pod.error.renderFailed",
  POD_RENDER_FONT_UNAVAILABLE: "i18n.pod.error.renderFontUnavailable",
  POD_RENDER_LAYOUT_INVALID: "i18n.pod.error.renderLayoutInvalid",
  POD_RENDER_OUTPUT_FAILED: "i18n.pod.error.renderFailed",
  POD_RENDER_PAYLOAD_INVALID: "i18n.pod.error.renderPayloadInvalid",
  POD_RENDER_PDF_FAILED: "i18n.pod.error.renderFailed",
  POD_RENDER_SCHEMA_VERSION: "i18n.pod.error.renderPayloadInvalid",
  POD_RENDER_TEXT_OVERFLOW: "i18n.pod.error.renderTextOverflow",
  POD_RENDER_TOTAL_MISMATCH: "i18n.pod.error.renderTotalMismatch",
  POD_RENDER_XLSX_FAILED: "i18n.pod.error.renderFailed",
  POD_REVISION_CONFLICT: "i18n.pod.error.revisionConflict",
  POD_REVISION_NOT_FOUND: "i18n.pod.error.revisionNotFound",
  POD_REVISION_NOT_GENERATED: "i18n.pod.error.revisionNotGenerated",
  POD_TOO_MANY_LINES: "i18n.pod.error.tooManyLines",
  POD_VOIDED: "i18n.pod.error.voided",
  POD_VOID_REASON_INVALID: "i18n.pod.error.voidReasonInvalid",
  POD_VOID_REASON_REQUIRED: "i18n.pod.error.voidReasonRequired",
};

export const POD_ERROR_CODES_WITH_MESSAGES = Object.keys(ERROR_KEYS);

export function podErrorKey(code: string | null | undefined): MessageKey {
  return ERROR_KEYS[code ?? ""] ?? "i18n.pod.error.requestFailed";
}

const WARNING_KEYS: Record<string, MessageKey> = {
  FBA_FORMAT_INVALID: "i18n.pod.warning.fbaFormatInvalid",
  FBA_MISSING: "i18n.pod.warning.fbaMissing",
  FBA_MULTIPLE_IN_CELL: "i18n.pod.warning.fbaMultiple",
  FBA_TEXT_TRIMMED: "i18n.pod.warning.fbaTextTrimmed",
  POD_FBA_ON_OTHER_POD: "i18n.pod.warning.fbaOnOtherPod",
  REFERENCE_MISSING: "i18n.pod.warning.referenceMissing",
  WEIGHT_MISSING: "i18n.pod.warning.weightMissing",
};

export function podWarningKey(code: string): MessageKey {
  return WARNING_KEYS[code] ?? "i18n.pod.warning.unknown";
}

const GENERATION_KEYS: Record<string, MessageKey> = {
  FAILED: "i18n.pod.generation.failed",
  GENERATED: "i18n.pod.generation.generated",
  QUEUED: "i18n.pod.generation.queued",
};

export function podGenerationKey(status: string | null | undefined): MessageKey {
  return GENERATION_KEYS[status ?? ""] ?? "i18n.pod.generation.unknown";
}

const STATUS_KEYS: Record<string, MessageKey> = {
  ACTIVE: "i18n.pod.status.active",
  VOIDED: "i18n.pod.status.voided",
};

export function podStatusKey(status: string): MessageKey {
  return STATUS_KEYS[status] ?? "i18n.pod.status.active";
}

const AUDIT_KEYS: Record<string, MessageKey> = {
  CREATED: "i18n.pod.audit.created",
  GENERATED: "i18n.pod.audit.generated",
  GENERATION_FAILED: "i18n.pod.audit.generationFailed",
  PDF_DOWNLOADED: "i18n.pod.audit.pdfDownloaded",
  PRINT_REQUESTED: "i18n.pod.audit.printRequested",
  REVISED: "i18n.pod.audit.revised",
  VOIDED: "i18n.pod.audit.voided",
  XLSX_DOWNLOADED: "i18n.pod.audit.xlsxDownloaded",
};

export function podAuditEventKey(code: string): MessageKey {
  return AUDIT_KEYS[code] ?? "i18n.pod.audit.other";
}

/** Validation errors carry `details.errors[] = { code, path }`. */
export interface PodFieldError {
  code: string;
  path: string;
}

export function podFieldErrors(details: unknown): PodFieldError[] {
  if (!details || typeof details !== "object") return [];
  const errors = (details as { errors?: unknown }).errors;
  if (!Array.isArray(errors)) return [];
  return errors.flatMap((item) => {
    if (!item || typeof item !== "object") return [];
    const { code, path } = item as { code?: unknown; path?: unknown };
    return typeof code === "string"
      ? [{ code, path: typeof path === "string" ? path : "" }]
      : [];
  });
}

// ------------------------------------------------------------------ composer state

export interface ComposerLineSource {
  fbaShipmentId: string | null;
  referenceNo: string | null;
  cartons: number | null;
  weightKg: string | null;
}

export interface ComposerLineEdit {
  fbaShipmentId: string;
  referenceNo: string;
  cartons: string;
  weightKg: string;
}

export interface ComposerLine {
  containerLineId: string;
  lineNo: number;
  selected: boolean;
  source: ComposerLineSource;
  sourceWarnings: PodLineWarning[];
  edit: ComposerLineEdit;
}

export interface ComposerContainer {
  containerId: string;
  containerNo: string;
  systemPallets: number;
  usedPallets: number;
  defaultPallets: number;
  palletInput: string;
  lines: ComposerLine[];
}

const SOURCE_FBA_WARNINGS = new Set([
  "FBA_FORMAT_INVALID",
  "FBA_MULTIPLE_IN_CELL",
  "FBA_TEXT_TRIMMED",
]);

function sourceEdit(source: ComposerLineSource): ComposerLineEdit {
  return {
    fbaShipmentId: source.fbaShipmentId ?? "",
    referenceNo: source.referenceNo ?? "",
    cartons: source.cartons === null ? "" : String(source.cartons),
    weightKg: source.weightKg ?? "",
  };
}

function candidateSource(line: PodCandidateLine): ComposerLineSource {
  return {
    fbaShipmentId: line.fbaShipmentId,
    referenceNo: line.referenceNo,
    cartons: line.cartons,
    weightKg: line.weightKg,
  };
}

/** Effective edit values of a saved revision line: its override, else its source. */
function revisionEdit(line: PodRevisionLine): ComposerLineEdit {
  return {
    fbaShipmentId: line.override.fbaShipmentId ?? line.source.fbaShipmentId ?? "",
    referenceNo: line.override.referenceNo ?? line.source.referenceNo ?? "",
    cartons: String(line.override.cartons ?? line.source.cartons ?? ""),
    weightKg: line.override.weightKg ?? line.source.weightKg ?? "",
  };
}

/** A new container on the composer: every line ticked, pallets at the default. */
export function composerContainerFromCandidates(
  candidates: PodCandidatesResponse,
  saved?: PodRevisionContainer,
): ComposerContainer {
  const savedLines = new Map(
    (saved?.lines ?? []).map((line) => [line.containerLineId, line]),
  );
  return {
    containerId: candidates.container.id,
    containerNo: candidates.container.containerNo,
    systemPallets: candidates.systemPallets,
    usedPallets: candidates.usedPallets,
    defaultPallets: candidates.defaultPallets,
    palletInput: String(saved?.palletOverride ?? candidates.defaultPallets),
    lines: [...candidates.lines]
      .sort((left, right) => left.lineNo - right.lineNo)
      .map((line) => {
        const savedLine = savedLines.get(line.containerLineId);
        const source = candidateSource(line);
        return {
          containerLineId: line.containerLineId,
          lineNo: line.lineNo,
          selected: saved ? Boolean(savedLine) : true,
          source,
          sourceWarnings: line.warnings,
          edit: savedLine ? revisionEdit(savedLine) : sourceEdit(source),
        };
      }),
  };
}

/** Fallback for an edit whose candidates could not be loaded: the saved lines only. */
export function composerContainerFromRevision(
  saved: PodRevisionContainer,
): ComposerContainer {
  return {
    containerId: saved.containerId,
    containerNo: saved.containerNo,
    systemPallets: saved.systemPallets,
    usedPallets: saved.usedPallets,
    defaultPallets: saved.defaultPallets,
    palletInput: String(saved.palletOverride ?? saved.defaultPallets),
    lines: [...saved.lines]
      .sort((left, right) => left.lineNo - right.lineNo)
      .map((line) => ({
        containerLineId: line.containerLineId,
        lineNo: line.lineNo,
        selected: true,
        source: line.source,
        sourceWarnings: line.warnings.filter(
          (warning) => warning.code !== "POD_FBA_ON_OTHER_POD",
        ),
        edit: revisionEdit(line),
      })),
  };
}

// ------------------------------------------------------------------ values

function normalizeFba(value: string): string {
  return value.replace(/\s+/gu, " ").trim().toUpperCase();
}

function normalizeText(value: string): string {
  return value.replace(/\s+/gu, " ").trim();
}

const INTEGER_PATTERN = /^(?:0|[1-9]\d{0,8})$/;
const WEIGHT_PATTERN = /^(?:0|[1-9]\d{0,8})(?:\.\d{1,3})?$/;

export function parseNonNegativeInteger(value: string): number | null {
  const trimmed = value.trim();
  return INTEGER_PATTERN.test(trimmed) ? Number(trimmed) : null;
}

function sameWeight(left: string, right: string | null): boolean {
  if (right === null) return left === "";
  const a = Number(left);
  const b = Number(right);
  return Number.isFinite(a) && Number.isFinite(b) && a === b;
}

export type ComposerField = keyof ComposerLineEdit;

/** True when the office changed this field away from the source value. */
export function lineFieldChanged(line: ComposerLine, field: ComposerField): boolean {
  const value = line.edit[field];
  switch (field) {
    case "fbaShipmentId":
      return normalizeFba(value) !== (line.source.fbaShipmentId ?? "");
    case "referenceNo":
      return (
        normalizeText(value) !== "" &&
        normalizeText(value) !== (line.source.referenceNo ?? "")
      );
    case "cartons":
      return (
        value.trim() !== "" &&
        value.trim() !== String(line.source.cartons ?? "")
      );
    case "weightKg":
      return value.trim() !== "" && !sameWeight(value.trim(), line.source.weightKg);
  }
}

/** FBA input is offered when the source is missing or doubtful, or already overridden. */
export function lineFbaEditable(line: ComposerLine): boolean {
  return (
    !line.source.fbaShipmentId ||
    line.sourceWarnings.some((warning) => SOURCE_FBA_WARNINGS.has(warning.code)) ||
    lineFieldChanged(line, "fbaShipmentId")
  );
}

function effectiveCartons(line: ComposerLine): number | null {
  if (line.edit.cartons.trim() === "") return line.source.cartons;
  return parseNonNegativeInteger(line.edit.cartons);
}

function mergedSourceWarning(
  line: ComposerLine,
  code: string,
  field: "cartons" | "weightKg",
): PodLineWarning | null {
  return (
    line.sourceWarnings.find(
      (warning) => warning.code === code && warning.field === field,
    ) ?? null
  );
}

/**
 * Live warnings of one line from its current values: FBA missing, source FBA
 * doubts while the FBA is not overridden, Ref# missing, weight missing and
 * "already on POD …" while the FBA is the source FBA. FILE-UPLOAD-04: a row
 * covered by a merged weight says "merged with row N" instead of "weight
 * missing" until a weight is entered; the anchor row says "total of rows …"
 * while its value is unchanged (same for cartons).
 */
export function composerLineWarnings(line: ComposerLine): PodLineWarning[] {
  const warnings: PodLineWarning[] = [];
  const fbaOverridden = lineFieldChanged(line, "fbaShipmentId");
  if (!normalizeFba(line.edit.fbaShipmentId)) {
    warnings.push({ code: "FBA_MISSING" });
  } else if (!fbaOverridden) {
    for (const warning of line.sourceWarnings) {
      if (SOURCE_FBA_WARNINGS.has(warning.code)) warnings.push({ code: warning.code });
    }
  }
  if (!normalizeText(line.edit.referenceNo) && !line.source.referenceNo) {
    warnings.push({ code: "REFERENCE_MISSING" });
  }
  if (!line.edit.weightKg.trim() && !line.source.weightKg) {
    warnings.push(
      mergedSourceWarning(line, MERGED_CELL_VALUE_SHARED, "weightKg") ?? {
        code: "WEIGHT_MISSING",
      },
    );
  } else if (!lineFieldChanged(line, "weightKg")) {
    const total = mergedSourceWarning(line, MERGED_CELL_VALUE_TOTAL, "weightKg");
    if (total) warnings.push(total);
  }
  if (!line.edit.cartons.trim() && line.source.cartons === null) {
    const shared = mergedSourceWarning(line, MERGED_CELL_VALUE_SHARED, "cartons");
    if (shared) warnings.push(shared);
  } else if (!lineFieldChanged(line, "cartons")) {
    const total = mergedSourceWarning(line, MERGED_CELL_VALUE_TOTAL, "cartons");
    if (total) warnings.push(total);
  }
  if (!fbaOverridden) {
    for (const warning of line.sourceWarnings) {
      if (warning.code === "POD_FBA_ON_OTHER_POD") warnings.push(warning);
    }
  }
  return warnings;
}

export function palletInputValid(container: ComposerContainer): boolean {
  return parseNonNegativeInteger(container.palletInput) !== null;
}

/** "Manually adjusted": the pallet count differs from the default. */
export function palletAdjusted(container: ComposerContainer): boolean {
  const value = parseNonNegativeInteger(container.palletInput);
  return value !== null && value !== container.defaultPallets;
}

export interface ComposerTotals {
  pallets: number;
  cartons: number;
  selectedLines: number;
  lines: number;
}

/** Display-only totals; the saved revision shows the server's totals. */
export function composerTotals(containers: ComposerContainer[]): ComposerTotals {
  return containers.reduce<ComposerTotals>(
    (totals, container) => {
      const selected = container.lines.filter((line) => line.selected);
      return {
        pallets:
          totals.pallets +
          (parseNonNegativeInteger(container.palletInput) ?? container.defaultPallets),
        cartons:
          totals.cartons +
          selected.reduce((sum, line) => sum + (effectiveCartons(line) ?? 0), 0),
        selectedLines: totals.selectedLines + selected.length,
        lines: totals.lines + container.lines.length,
      };
    },
    { pallets: 0, cartons: 0, selectedLines: 0, lines: 0 },
  );
}

/** Ticked lines with their overrides; values equal to the source are not sent. */
export function composerSelections(
  containers: ComposerContainer[],
): PodContainerSelectionInput[] {
  return containers.map((container) => {
    const pallets = parseNonNegativeInteger(container.palletInput);
    const selection: PodContainerSelectionInput = {
      containerId: container.containerId,
      lines: container.lines
        .filter((line) => line.selected)
        .map((line) => {
          const item: PodLineSelectionInput = {
            containerLineId: line.containerLineId,
          };
          if (lineFieldChanged(line, "fbaShipmentId")) {
            item.overrideFbaShipmentId = normalizeFba(line.edit.fbaShipmentId);
          }
          if (lineFieldChanged(line, "referenceNo")) {
            item.overrideReferenceNo = normalizeText(line.edit.referenceNo);
          }
          if (lineFieldChanged(line, "cartons")) {
            const cartons = parseNonNegativeInteger(line.edit.cartons);
            // An invalid value is sent as typed so the API returns its stable code.
            item.overrideCartons = (cartons ?? line.edit.cartons.trim()) as number;
          }
          if (lineFieldChanged(line, "weightKg")) {
            item.overrideWeightKg = line.edit.weightKg.trim();
          }
          return item;
        }),
    };
    if (pallets === null) {
      selection.palletOverride = container.palletInput.trim() as unknown as number;
    } else if (pallets !== container.defaultPallets) {
      selection.palletOverride = pallets;
    }
    return selection;
  });
}

export function weightInputValid(value: string): boolean {
  return value.trim() === "" || WEIGHT_PATTERN.test(value.trim());
}

/**
 * One idempotency key per save attempt: the same payload retried after a
 * network failure reuses the key, a changed payload gets a new one.
 */
export interface IdempotencyState {
  key: string;
  fingerprint: string;
}

export function idempotencyKeyFor(
  previous: IdempotencyState | null,
  fingerprint: string,
  createKey: () => string,
): IdempotencyState {
  if (previous && previous.fingerprint === fingerprint) return previous;
  return { key: createKey(), fingerprint };
}

export function newIdempotencyKey(): string {
  const random =
    typeof crypto !== "undefined" && typeof crypto.randomUUID === "function"
      ? crypto.randomUUID()
      : `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 12)}`;
  return `pod-web-${random}`;
}

/**
 * Maps an API validation path such as `containers[1].lines[3].overrideCartons`
 * to the composer line it names (only ticked lines are sent, in order).
 */
export function lineIdForErrorPath(
  containers: ComposerContainer[],
  path: string,
): string | null {
  const match = /^containers\[(\d+)\]\.lines\[(\d+)\]/.exec(path);
  if (!match) return null;
  const container = containers[Number(match[1])];
  const line = container?.lines.filter((item) => item.selected)[Number(match[2])];
  return line?.containerLineId ?? null;
}

export function containerIdForErrorPath(
  containers: ComposerContainer[],
  path: string,
): string | null {
  const match = /^containers\[(\d+)\]/.exec(path);
  return match ? (containers[Number(match[1])]?.containerId ?? null) : null;
}
