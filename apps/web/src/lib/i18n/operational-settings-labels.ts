import type {
  OperationalSettingFieldResponse,
  OperationalSettingReadOnlyReason,
} from "../api-client";
import type { Locale, MessageKey } from "./catalog";
import { createTranslator } from "./translator";

const categoryKeys: Record<string, MessageKey> = {
  Deployment: "Deployment",
  "Generated files": "Generated files",
  "Operational profile": "Operational profile",
  "Pallet calculation": "Pallet calculation",
  "Warehouse rules": "Warehouse rules",
};

const fieldLabelKeys: Record<string, MessageKey> = {
  backupPolicy: "Backup policy",
  deliveryPhase: "Delivery phase",
  duplicateImportPolicy: "Duplicate import policy",
  inventorySource: "Inventory source",
  labelHeightMm: "Label height mm",
  labelWidthMm: "Label width mm",
  manualCorrectionPolicy: "Manual correction policy",
  operationalTimeZone: "Operational time zone",
  palletLengthM: "Pallet length m",
  palletWidthM: "Pallet width m",
  qrTargetSizeMm: "QR target size mm",
  reportTemplateName: "Report template",
  runtimeMode: "Runtime mode",
  siteName: "Site name",
  storagePolicy: "Storage policy",
  unloadingWageOceanContainerRateCad: "Ocean container unloading wage CAD",
  unloadingWageUsToCanadaTransferRateCad:
    "US-to-Canada transfer unloading wage CAD",
};

const fieldDescriptionKeys: Record<string, MessageKey> = {
  backupPolicy: "PostgreSQL backup expectation for production operations.",
  deliveryPhase: "Current rollout stage of this system, for reference.",
  duplicateImportPolicy:
    "Policy for uploaded Excel files with the same SHA-256.",
  inventorySource: "Authoritative source for remaining pallet inventory.",
  labelHeightMm: "Physical PDF label height in millimeters.",
  labelWidthMm: "Physical PDF label width in millimeters.",
  manualCorrectionPolicy:
    "How office corrections are tracked after parser output.",
  operationalTimeZone:
    "IANA time zone in which business times are shown and grouped into work days and pay months.",
  palletLengthM: "Pallet footprint length in meters used by the pallet policy.",
  palletWidthM: "Pallet footprint width in meters used by the pallet policy.",
  qrTargetSizeMm: "Target QR print box size in millimeters.",
  reportTemplateName: "Company unloading report template name.",
  runtimeMode: "Expected local and production runtime mode.",
  siteName:
    "Name of this warehouse site, for reference. Other pages do not show it.",
  storagePolicy: "Persistence expectation for uploads, reports, and labels.",
  unloadingWageOceanContainerRateCad:
    "Default unloading wage rate for one ocean pay container.",
  unloadingWageUsToCanadaTransferRateCad:
    "Default unloading wage rate for one trailer-group pay container.",
};

const optionLabelKeys: Record<string, Record<string, MessageKey>> = {
  deliveryPhase: {
    "P2 Office": "P2 Office",
    "P5 Pilot Ready": "P5 Pilot Ready",
    "Pilot Running": "Pilot Running",
    Production: "Production",
  },
  duplicateImportPolicy: {
    block: "Block duplicate uploads",
    warn: "Warn and keep existing import",
  },
  inventorySource: {
    backend_state: "Backend/database state",
  },
  manualCorrectionPolicy: {
    admin_approval: "Admin approval required",
    audit_required: "Audit required",
  },
  operationalTimeZone: {
    "America/Edmonton": "Calgary / Edmonton",
    "America/Toronto": "Toronto",
    "America/Vancouver": "Vancouver",
    UTC: "UTC",
  },
  runtimeMode: {
    docker_compose: "Docker Compose full stack",
  },
};

// Fixed text values (WEB-OPS-13) are system copy, so they are localized too.
const textValueKeys: Record<string, Record<string, MessageKey>> = {
  backupPolicy: {
    "Daily PostgreSQL backup before schema migrations.":
      "Daily PostgreSQL backup before schema migrations.",
  },
  reportTemplateName: {
    "Company Excel template": "Company Excel template",
  },
  siteName: {
    "Bestar Warehouse Office": "Bestar Warehouse Office",
  },
  storagePolicy: {
    "Persistent upload, report, and label file storage.":
      "Persistent upload, report, and label file storage.",
  },
};

const readOnlyReasonKeys: Record<OperationalSettingReadOnlyReason, MessageKey> = {
  DEPLOYMENT_CONFIG: "i18n.settings.readOnly.deploymentConfig",
  SYSTEM_FIXED: "i18n.settings.readOnly.systemFixed",
};

export function operationalSettingCategoryLabel(
  category: string | null | undefined,
  locale: Locale,
): string {
  const { t } = createTranslator(locale);
  return t(categoryKeys[category?.trim() ?? ""] ?? "i18n.settings.unknownCategory");
}

export function operationalSettingFieldLabel(
  fieldKey: string,
  locale: Locale,
): string {
  const { format, t } = createTranslator(locale);
  const key = fieldLabelKeys[fieldKey];
  return key ? t(key) : format("i18n.settings.unknownField", { key: fieldKey });
}

export function operationalSettingFieldDescription(
  fieldKey: string,
  locale: Locale,
): string {
  const { t } = createTranslator(locale);
  return t(
    fieldDescriptionKeys[fieldKey] ?? "i18n.settings.fieldDescriptionUnavailable",
  );
}

export function operationalSettingOptionLabel(
  fieldKey: string,
  value: string,
  locale: Locale,
): string {
  const { format, t } = createTranslator(locale);
  const key = optionLabelKeys[fieldKey]?.[value];
  return key ? t(key) : format("i18n.settings.unknownOption", { value });
}

/**
 * Display text for a setting value. Known values come from the catalog; any
 * other value (for example a time zone set in the deployment configuration)
 * is shown as it is, never mixed with copy from the other language.
 */
export function operationalSettingValueLabel(
  field: Pick<OperationalSettingFieldResponse, "inputType" | "key" | "value">,
  locale: Locale,
): string {
  const { t } = createTranslator(locale);
  const keys =
    field.inputType === "select"
      ? optionLabelKeys[field.key]
      : field.inputType === "number"
        ? undefined
        : textValueKeys[field.key];
  const key = keys?.[field.value];
  return key ? t(key) : field.value;
}

export function operationalSettingReadOnlyReasonLabel(
  reason: OperationalSettingReadOnlyReason,
  locale: Locale,
): string {
  const { t } = createTranslator(locale);
  return t(readOnlyReasonKeys[reason] ?? readOnlyReasonKeys.SYSTEM_FIXED);
}

export function operationalTimeZoneMismatchMessage(
  mismatch: { apiTimeZone: string; webTimeZone: string },
  locale: Locale,
): string {
  const { format } = createTranslator(locale);
  return format("i18n.settings.timeZoneMismatch", {
    apiTimeZone: mismatch.apiTimeZone,
    webTimeZone: mismatch.webTimeZone,
  });
}
