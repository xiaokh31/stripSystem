import type { Locale } from "../../lib/i18n/catalog";
import { uploadQueueStatusLabel } from "../../lib/i18n/status-labels";

export const IMPORT_FILE_EXTENSIONS = [".xlsx", ".xls"] as const;
export const MAX_IMPORT_UPLOAD_BYTES = 50 * 1024 * 1024;

export type UploadStatus =
  | "queued"
  | "uploading"
  | "success"
  | "duplicate"
  | "error"
  | "invalid";

export interface FileLike {
  name: string;
  size?: number;
}

export interface ExistingImportSummary {
  id: string;
  originalFilename: string;
  fileSha256?: string;
  importStatus?: string;
  parseStatus?: string;
}

export interface UploadQueueItem {
  id: string;
  fileName: string;
  fileSizeBytes: number;
  progressPercent: number | null;
  status: UploadStatus;
  errorCode?: string;
  errorMessage?: string;
  existingImport?: ExistingImportSummary;
}

export interface UploadFailureInput {
  code: string;
  message: string;
  details?: unknown;
}

/** FILE-UPLOAD-02: .xlsx and legacy .xls; the API re-checks the content. */
export function isAllowedImportFile(file: FileLike): boolean {
  const name = file.name.trim().toLowerCase();
  return IMPORT_FILE_EXTENSIONS.some((extension) => name.endsWith(extension));
}

export function isWithinImportUploadLimit(file: FileLike): boolean {
  return (file.size ?? 0) <= MAX_IMPORT_UPLOAD_BYTES;
}

export function buildUploadQueue(files: readonly FileLike[]): UploadQueueItem[] {
  return files.map((file, index) => {
    const validType = isAllowedImportFile(file);
    const validSize = isWithinImportUploadLimit(file);
    const valid = validType && validSize;

    return {
      id: `${index}-${file.name}-${file.size ?? 0}`,
      fileName: file.name,
      fileSizeBytes: file.size ?? 0,
      progressPercent: valid ? 0 : null,
      status: valid ? "queued" : "invalid",
      errorCode: valid
        ? undefined
        : validType
          ? "UPLOAD_FILE_TOO_LARGE"
          : "INVALID_FILE_TYPE",
      errorMessage: valid
        ? undefined
        : validType
          ? "This file is larger than the 50 MB application upload limit. Choose a smaller .xlsx or .xls file."
          : "Only .xlsx or .xls files can be uploaded.",
    };
  });
}

export function clampProgressPercent(value: number): number {
  if (!Number.isFinite(value)) {
    return 0;
  }

  return Math.max(0, Math.min(100, Math.round(value)));
}

export function classifyUploadFailure(
  input: UploadFailureInput,
): Pick<
  UploadQueueItem,
  "status" | "errorCode" | "errorMessage" | "existingImport"
> {
  const existingImport = extractExistingImport(input.details);

  return {
    status: input.code === "DUPLICATE_IMPORT" ? "duplicate" : "error",
    errorCode: input.code,
    errorMessage: input.message,
    existingImport,
  };
}

export function formatFileSize(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) {
    return "0 B";
  }

  const units = ["B", "KB", "MB", "GB"];
  let value = bytes;
  let unitIndex = 0;

  while (value >= 1024 && unitIndex < units.length - 1) {
    value /= 1024;
    unitIndex += 1;
  }

  return `${value.toFixed(unitIndex === 0 ? 0 : 1)} ${units[unitIndex]}`;
}

export function uploadStatusLabel(
  status: UploadStatus,
  locale?: Locale,
): string {
  return uploadQueueStatusLabel(status, locale);
}

function extractExistingImport(details: unknown): ExistingImportSummary | undefined {
  if (!isRecord(details)) {
    return undefined;
  }

  const existingImport = details.existingImport;
  if (!isRecord(existingImport)) {
    return undefined;
  }

  if (
    typeof existingImport.id !== "string" ||
    typeof existingImport.originalFilename !== "string"
  ) {
    return undefined;
  }

  return {
    id: existingImport.id,
    originalFilename: existingImport.originalFilename,
    fileSha256:
      typeof existingImport.fileSha256 === "string"
        ? existingImport.fileSha256
        : undefined,
    importStatus:
      typeof existingImport.importStatus === "string"
        ? existingImport.importStatus
        : undefined,
    parseStatus:
      typeof existingImport.parseStatus === "string"
        ? existingImport.parseStatus
        : undefined,
  };
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object";
}
