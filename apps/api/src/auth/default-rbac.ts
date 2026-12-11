import {
  PERMISSIONS,
  ROLE_CODES,
  PermissionCode,
  RoleCode,
} from './permissions';

export interface DefaultPermission {
  code: PermissionCode;
  category: string;
  description: string;
}

export interface DefaultRole {
  code: RoleCode;
  displayName: string;
  description: string;
  isSystem: boolean;
}

export const DEFAULT_PERMISSIONS: DefaultPermission[] = [
  permission(PERMISSIONS.imports.read, 'imports', 'Read import files.'),
  permission(PERMISSIONS.imports.create, 'imports', 'Upload import files.'),
  permission(PERMISSIONS.imports.parse, 'imports', 'Parse import files.'),
  permission(PERMISSIONS.imports.delete, 'imports', 'Delete bad imports.'),
  permission(PERMISSIONS.containers.read, 'containers', 'Read containers.'),
  permission(
    PERMISSIONS.containers.create,
    'containers',
    'Create manual containers.',
  ),
  permission(
    PERMISSIONS.containers.update,
    'containers',
    'Update containers and destinations.',
  ),
  permission(
    PERMISSIONS.corrections.read,
    'corrections',
    'Read correction feedback.',
  ),
  permission(
    PERMISSIONS.corrections.create,
    'corrections',
    'Create correction feedback.',
  ),
  permission(PERMISSIONS.reports.read, 'reports', 'Read generated files.'),
  permission(
    PERMISSIONS.reports.generate,
    'reports',
    'Generate unloading reports.',
  ),
  permission(
    PERMISSIONS.labels.generate,
    'labels',
    'Generate pallet label PDFs.',
  ),
  permission(PERMISSIONS.labels.reprint, 'labels', 'Reprint pallet labels.'),
  permission(
    PERMISSIONS.inventory.read,
    'inventory',
    'Read inventory and progress.',
  ),
  permission(
    PERMISSIONS.inventory.adjust,
    'inventory',
    'Create auditable manual inventory depletion records.',
  ),
  permission(PERMISSIONS.loadJobs.read, 'load_jobs', 'Read load jobs.'),
  permission(PERMISSIONS.loadJobs.create, 'load_jobs', 'Create load jobs.'),
  permission(PERMISSIONS.loadJobs.update, 'load_jobs', 'Update load jobs.'),
  permission(PERMISSIONS.loadJobs.delete, 'load_jobs', 'Delete load jobs.'),
  permission(PERMISSIONS.loadJobs.complete, 'load_jobs', 'Complete load jobs.'),
  permission(PERMISSIONS.scan.create, 'scan', 'Scan pallets into load jobs.'),
  permission(
    PERMISSIONS.scan.override,
    'scan',
    'Supervisor override for loaded pallet scan conflicts.',
  ),
  permission(PERMISSIONS.scan.reverse, 'scan', 'Reverse pallet scans.'),
  permission(PERMISSIONS.users.manage, 'users', 'Manage users.'),
  permission(
    PERMISSIONS.roles.manage,
    'roles',
    'Manage roles and permissions.',
  ),
  permission(
    PERMISSIONS.settings.read,
    'settings',
    'Read operational settings.',
  ),
  permission(
    PERMISSIONS.settings.update,
    'settings',
    'Update operational settings.',
  ),
  permission(
    PERMISSIONS.attendance.read,
    'attendance',
    'Read attendance imports and parse results.',
  ),
  permission(
    PERMISSIONS.attendance.create,
    'attendance',
    'Upload attendance files.',
  ),
  permission(
    PERMISSIONS.attendance.parse,
    'attendance',
    'Parse attendance files.',
  ),
  permission(
    PERMISSIONS.attendance.generate,
    'attendance',
    'Generate wage record workbooks.',
  ),
  permission(
    PERMISSIONS.attendance.deleteRows,
    'attendance',
    'Soft-delete attendance employee-day rows with an immutable audit event.',
  ),
  permission(
    PERMISSIONS.attendance.deleteImports,
    'attendance',
    'Soft-delete attendance imports with an immutable audit event.',
  ),
  permission(
    PERMISSIONS.unloadingWage.read,
    'unloading_wage',
    'Read unloading wage pay containers and settlements.',
  ),
  permission(
    PERMISSIONS.unloadingWage.classify,
    'unloading_wage',
    'Classify containers for unloading wage settlement.',
  ),
  permission(
    PERMISSIONS.unloadingWage.complete,
    'unloading_wage',
    'Complete unloading work and assign unloaders.',
  ),
  permission(
    PERMISSIONS.unloadingWage.settle,
    'unloading_wage',
    'Generate monthly unloading wage settlements.',
  ),
  permission(
    PERMISSIONS.unloadingSummary.read,
    'unloading_summary',
    'Read monthly unloading data summaries.',
  ),
  permission(
    PERMISSIONS.unloadingSummary.export,
    'unloading_summary',
    'Export monthly unloading data summary workbooks.',
  ),
  permission(
    PERMISSIONS.parserProfiles.read,
    'parser_profiles',
    'Read parser profiles and learning cases.',
  ),
  permission(
    PERMISSIONS.parserProfiles.train,
    'parser_profiles',
    'Create and link parser learning cases.',
  ),
  permission(
    PERMISSIONS.parserProfiles.review,
    'parser_profiles',
    'Review parser-profile parse evidence.',
  ),
  permission(
    PERMISSIONS.parserProfiles.approve,
    'parser_profiles',
    'Approve and govern parser profiles.',
  ),
  permission(
    PERMISSIONS.podWarehouse.read,
    'pod',
    'Read the POD Fulfillment Center Warehouse List.',
  ),
  permission(
    PERMISSIONS.podWarehouse.manage,
    'pod',
    'Create, edit, deactivate, delete and import Fulfillment Centers.',
  ),
  permission(
    PERMISSIONS.podDocument.read,
    'pod',
    'Read, search and download POD documents.',
  ),
  permission(
    PERMISSIONS.podDocument.create,
    'pod',
    'Create POD documents from unloaded containers.',
  ),
  permission(
    PERMISSIONS.podDocument.update,
    'pod',
    'Save new POD revisions and regenerate POD files.',
  ),
  permission(
    PERMISSIONS.podDocument.print,
    'pod',
    'Request printing of a POD revision PDF.',
  ),
  permission(
    PERMISSIONS.podDocument.void,
    'pod',
    'Void a POD document with a reason.',
  ),
];

export const DEFAULT_ROLES: DefaultRole[] = [
  role(ROLE_CODES.admin, 'Administrator', 'Full system access.', true),
  role(
    ROLE_CODES.hrManager,
    'Human Resources Manager',
    'HR work hours settlement manager.',
    true,
  ),
  role(ROLE_CODES.office, 'Office Staff', 'Office unloading operations.', true),
  role(
    ROLE_CODES.warehouse,
    'Warehouse Staff',
    'Warehouse loading and scan operations.',
    true,
  ),
  role(
    ROLE_CODES.warehouseManager,
    'Warehouse Manager',
    'Container unloading wage settlement manager.',
    true,
  ),
  role(ROLE_CODES.system, 'System Service', 'Non-human worker account.', true),
];

export const DEFAULT_ROLE_PERMISSION_CODES: Record<RoleCode, PermissionCode[]> =
  {
    [ROLE_CODES.admin]: DEFAULT_PERMISSIONS.map((item) => item.code),
    [ROLE_CODES.office]: [
      PERMISSIONS.imports.read,
      PERMISSIONS.imports.create,
      PERMISSIONS.imports.parse,
      PERMISSIONS.imports.delete,
      PERMISSIONS.containers.read,
      PERMISSIONS.containers.create,
      PERMISSIONS.containers.update,
      PERMISSIONS.corrections.read,
      PERMISSIONS.corrections.create,
      PERMISSIONS.reports.read,
      PERMISSIONS.reports.generate,
      PERMISSIONS.labels.generate,
      PERMISSIONS.labels.reprint,
      PERMISSIONS.inventory.read,
      PERMISSIONS.inventory.adjust,
      PERMISSIONS.loadJobs.read,
      PERMISSIONS.loadJobs.create,
      PERMISSIONS.loadJobs.update,
      PERMISSIONS.loadJobs.delete,
      PERMISSIONS.loadJobs.complete,
      PERMISSIONS.scan.create,
      PERMISSIONS.scan.override,
      PERMISSIONS.scan.reverse,
      PERMISSIONS.settings.read,
      PERMISSIONS.unloadingSummary.read,
      PERMISSIONS.unloadingSummary.export,
      PERMISSIONS.parserProfiles.read,
      PERMISSIONS.parserProfiles.train,
      PERMISSIONS.parserProfiles.review,
      PERMISSIONS.podWarehouse.read,
      PERMISSIONS.podWarehouse.manage,
      PERMISSIONS.podDocument.read,
      PERMISSIONS.podDocument.create,
      PERMISSIONS.podDocument.update,
      PERMISSIONS.podDocument.print,
      PERMISSIONS.podDocument.void,
    ],
    [ROLE_CODES.hrManager]: [
      PERMISSIONS.settings.read,
      PERMISSIONS.attendance.read,
      PERMISSIONS.attendance.create,
      PERMISSIONS.attendance.parse,
      PERMISSIONS.attendance.generate,
      PERMISSIONS.attendance.deleteRows,
      PERMISSIONS.attendance.deleteImports,
    ],
    [ROLE_CODES.warehouse]: [
      PERMISSIONS.loadJobs.read,
      PERMISSIONS.loadJobs.update,
      PERMISSIONS.loadJobs.complete,
      PERMISSIONS.scan.create,
      PERMISSIONS.scan.reverse,
      PERMISSIONS.inventory.read,
      PERMISSIONS.settings.read,
    ],
    [ROLE_CODES.warehouseManager]: [
      PERMISSIONS.settings.read,
      PERMISSIONS.containers.read,
      PERMISSIONS.corrections.create,
      PERMISSIONS.unloadingWage.read,
      PERMISSIONS.unloadingWage.classify,
      PERMISSIONS.unloadingWage.complete,
      PERMISSIONS.unloadingWage.settle,
      PERMISSIONS.unloadingSummary.read,
      PERMISSIONS.unloadingSummary.export,
      PERMISSIONS.podWarehouse.read,
      PERMISSIONS.podDocument.read,
      PERMISSIONS.podDocument.print,
    ],
    [ROLE_CODES.system]: [
      PERMISSIONS.imports.parse,
      PERMISSIONS.reports.generate,
      PERMISSIONS.labels.generate,
      PERMISSIONS.inventory.read,
      PERMISSIONS.settings.read,
      PERMISSIONS.attendance.parse,
      PERMISSIONS.attendance.generate,
      PERMISSIONS.unloadingWage.settle,
    ],
  };

function permission(
  code: PermissionCode,
  category: string,
  description: string,
): DefaultPermission {
  return { code, category, description };
}

function role(
  code: RoleCode,
  displayName: string,
  description: string,
  isSystem: boolean,
): DefaultRole {
  return { code, displayName, description, isSystem };
}
