import type { AuthUserResponse } from "../../lib/api-client";
import type { MessageKey } from "../../lib/i18n/catalog";
import {
  ATTENDANCE_READ_PERMISSION,
  INVENTORY_READ_PERMISSION,
  POD_DOCUMENT_READ_PERMISSION,
  POD_WAREHOUSE_READ_PERMISSION,
  UNLOADING_SUMMARY_READ_PERMISSION,
  UNLOADING_WAGE_READ_PERMISSION,
  canManageAccounts,
  canManageOfficeLoadJobs,
  hasPermission,
} from "../../lib/permissions";

export interface PermissionAwareNavItem {
  href: string;
  label: MessageKey;
  requiredPermissions?: string[];
}

export const OFFICE_NAV_ITEMS: readonly PermissionAwareNavItem[] = [
  { href: "/", label: "Dashboard" },
  {
    href: "/imports",
    label: "Imports",
    requiredPermissions: ["imports.read"],
  },
  {
    href: "/containers",
    label: "Containers",
    requiredPermissions: ["containers.read"],
  },
  {
    href: "/parser-profiles",
    label: "Parser profiles",
    requiredPermissions: ["parser_profiles.read"],
  },
  {
    href: "/inventory",
    label: "Inventory",
    requiredPermissions: [INVENTORY_READ_PERMISSION],
  },
  {
    href: "/load-jobs",
    label: "Load Jobs",
    requiredPermissions: ["load_jobs.create"],
  },
  {
    href: "/reports",
    label: "Reports",
    requiredPermissions: [
      INVENTORY_READ_PERMISSION,
      ATTENDANCE_READ_PERMISSION,
      UNLOADING_WAGE_READ_PERMISSION,
      UNLOADING_SUMMARY_READ_PERMISSION,
    ],
  },
  {
    href: "/pod",
    label: "POD",
    requiredPermissions: [POD_DOCUMENT_READ_PERMISSION, POD_WAREHOUSE_READ_PERMISSION],
  },
  {
    href: "/work-hours",
    label: "Work Hours",
    requiredPermissions: [ATTENDANCE_READ_PERMISSION],
  },
  {
    href: "/mobile/load-jobs",
    label: "Mobile Scan",
    requiredPermissions: ["scan.create"],
  },
  { href: "/settings", label: "Settings" },
  {
    href: "/admin/users",
    label: "Admin",
    requiredPermissions: ["users.manage", "roles.manage"],
  },
];

export function visibleOfficeNavItems(
  user: AuthUserResponse,
): PermissionAwareNavItem[] {
  return OFFICE_NAV_ITEMS.filter((item) => {
    if (item.href === "/admin/users") {
      return canManageAccounts(user);
    }

    if (item.href === "/load-jobs") {
      return canManageOfficeLoadJobs(user);
    }

    return (
      item.requiredPermissions === undefined ||
      item.requiredPermissions.some((permission) =>
        hasPermission(user, permission),
      )
    );
  });
}
