export type OperationalSettingInputType =
  | 'number'
  | 'select'
  | 'text'
  | 'textarea';

/**
 * Why a setting cannot be edited on the Settings page. Stable values only;
 * the Web maps them to localized copy.
 * - SYSTEM_FIXED: the value is fixed by the system (code or business rule).
 * - DEPLOYMENT_CONFIG: the value comes from the deployment configuration.
 */
export type OperationalSettingReadOnlyReason =
  | 'SYSTEM_FIXED'
  | 'DEPLOYMENT_CONFIG';

export interface OperationalSettingOptionDto {
  label: string;
  value: string;
}

export interface OperationalSettingFieldDto {
  key: string;
  category: string;
  label: string;
  description: string;
  inputType: OperationalSettingInputType;
  value: string;
  defaultValue: string;
  editable: boolean;
  /** null for editable settings. */
  readOnlyReason: OperationalSettingReadOnlyReason | null;
  options?: OperationalSettingOptionDto[];
  min?: number;
  max?: number;
  updatedAt: string | null;
  updatedById: string | null;
}

export interface OperationalSettingsResponseDto {
  fields: OperationalSettingFieldDto[];
  updatedAt: string | null;
}

export interface PalletPolicySnapshotDto {
  policyVersion: string;
  settingsRevision: string;
  palletLengthM: string;
  palletWidthM: string;
  lowHeightM: string;
  otherHeightM: string;
  lowHeightCapacityCbm: string;
  otherDestinationCapacityCbm: string;
  yeg1ExtraPallets: number;
  lowHeightDestinationCodes: string[];
  otherDestinationAliases: string[];
  destinationAliasVersion: string;
}

export interface OperationalSettingsMutationResponseDto {
  settings: OperationalSettingsResponseDto;
  palletPolicy: PalletPolicySnapshotDto;
  audit: {
    actorUserId: string;
    action: 'settings.update';
    changedKeys: string[];
  };
}
