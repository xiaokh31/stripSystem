import type { MessageKey } from "@/lib/i18n/catalog";
import type {
  FulfillmentCenterImportResponse,
  FulfillmentCenterImportRowStatus,
} from "@/lib/api-client";

/** Stable API codes for the Warehouse List mapped to catalog keys. */
const ERROR_MESSAGE_KEYS: Record<string, MessageKey> = {
  FC_ADDRESS_INVALID: "i18n.pod.warehouseList.error.addressInvalid",
  FC_CODE_DUPLICATE: "i18n.pod.warehouseList.error.codeDuplicate",
  FC_CODE_INVALID: "i18n.pod.warehouseList.error.codeInvalid",
  FC_IMPORT_FILE_INVALID: "i18n.pod.warehouseList.error.importFileInvalid",
  FC_IMPORT_FILE_REQUIRED: "i18n.pod.warehouseList.error.importFileRequired",
  FC_IMPORT_MACRO_REJECTED: "i18n.pod.warehouseList.error.importMacroRejected",
  FC_IMPORT_SHEET_INVALID: "i18n.pod.warehouseList.error.importSheetInvalid",
  FC_IMPORT_STALE_PREVIEW: "i18n.pod.warehouseList.error.importStalePreview",
  FC_IMPORT_TOO_MANY_ROWS: "i18n.pod.warehouseList.error.importTooManyRows",
  FC_IN_USE: "i18n.pod.warehouseList.error.inUse",
  FC_NOT_FOUND: "i18n.pod.warehouseList.error.notFound",
  FC_POSTAL_CODE_INVALID: "i18n.pod.warehouseList.error.postalCodeInvalid",
  FORBIDDEN: "Permission denied",
};

export function warehouseListErrorKey(code: string | null | undefined): MessageKey {
  return ERROR_MESSAGE_KEYS[code ?? ""] ?? "i18n.pod.warehouseList.error.requestFailed";
}

const ROW_STATUS_KEYS: Record<FulfillmentCenterImportRowStatus, MessageKey> = {
  CONFLICT: "i18n.pod.warehouseList.rowStatus.conflict",
  INVALID: "i18n.pod.warehouseList.rowStatus.invalid",
  NEW: "i18n.pod.warehouseList.rowStatus.new",
  SAME: "i18n.pod.warehouseList.rowStatus.same",
};

export function importRowStatusKey(status: string): MessageKey {
  return (
    ROW_STATUS_KEYS[status as FulfillmentCenterImportRowStatus] ??
    "i18n.pod.warehouseList.rowStatus.invalid"
  );
}

const ROW_RESULT_KEYS: Record<string, MessageKey> = {
  FC_ADDRESS_INVALID: "i18n.pod.warehouseList.rowResult.addressInvalid",
  FC_CODE_INVALID: "i18n.pod.warehouseList.rowResult.codeInvalid",
  FC_IMPORT_CONFLICT: "i18n.pod.warehouseList.rowResult.conflict",
  FC_IMPORT_DUPLICATE_IN_FILE: "i18n.pod.warehouseList.rowResult.duplicateInFile",
  FC_IMPORT_NEW: "i18n.pod.warehouseList.rowResult.new",
  FC_IMPORT_SAME: "i18n.pod.warehouseList.rowResult.same",
  FC_POSTAL_CODE_INVALID: "i18n.pod.warehouseList.rowResult.postalCodeInvalid",
};

export function importRowResultKey(resultCode: string): MessageKey {
  return ROW_RESULT_KEYS[resultCode] ?? "i18n.pod.warehouseList.rowResult.unknown";
}

export type ImportRowTone = "danger" | "neutral" | "success" | "warning";

export function importRowTone(status: string): ImportRowTone {
  switch (status) {
    case "NEW":
      return "success";
    case "SAME":
      return "neutral";
    case "CONFLICT":
      return "warning";
    default:
      return "danger";
  }
}

/** Confirm is offered only for a fresh preview with at least one NEW row. */
export function canConfirmImport(
  preview: FulfillmentCenterImportResponse | null,
): boolean {
  return Boolean(
    preview && preview.status === "PREVIEWED" && preview.counts.newCount > 0,
  );
}

export function sourceLabelKey(source: string): MessageKey {
  return source === "IMPORT"
    ? "i18n.pod.warehouseList.sourceImport"
    : "i18n.pod.warehouseList.sourceManual";
}
