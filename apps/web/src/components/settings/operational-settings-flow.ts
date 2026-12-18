import type { OperationalSettingFieldResponse } from "../../lib/api-client";

export type OperationalSettingField = OperationalSettingFieldResponse;

export interface OperationalTimeZoneMismatch {
  apiTimeZone: string;
  webTimeZone: string;
}

export const OPERATIONAL_TIME_ZONE_SETTING_KEY = "operationalTimeZone";

export function valuesFromFields(
  fields: OperationalSettingField[],
): Record<string, string> {
  return Object.fromEntries(fields.map((field) => [field.key, field.value]));
}

/** Defaults are staged for editable settings only; read-only values never change. */
export function stagedDefaultValues(
  fields: OperationalSettingField[],
  draft: Record<string, string>,
): Record<string, string> {
  return {
    ...draft,
    ...Object.fromEntries(
      fields
        .filter((field) => field.editable)
        .map((field) => [field.key, field.defaultValue]),
    ),
  };
}

/** Saving submits editable settings only; the API rejects any read-only key. */
export function editableValuesFromDraft(
  fields: OperationalSettingField[],
  draft: Record<string, string>,
): Record<string, string> {
  return Object.fromEntries(
    fields
      .filter((field) => field.editable)
      .map((field) => [field.key, draft[field.key] ?? field.value]),
  );
}

/**
 * The API shows the operational time zone in effect on the server. The web
 * formats times with its own build-time value; a difference means the
 * deployment configuration is inconsistent.
 */
export function operationalTimeZoneMismatch(
  fields: OperationalSettingField[],
  webTimeZone: string,
): OperationalTimeZoneMismatch | null {
  const apiTimeZone = fields.find(
    (field) => field.key === OPERATIONAL_TIME_ZONE_SETTING_KEY,
  )?.value;
  if (!apiTimeZone || apiTimeZone === webTimeZone) {
    return null;
  }
  return { apiTimeZone, webTimeZone };
}
