import type { ReactNode } from "react";

// Inline line icons for the office navigation. Each icon is drawn on a 24x24
// grid with the same 1.75 stroke so the rail reads as one family in light and
// dark themes. No icon library is used.
const OFFICE_NAV_ICON_SHAPES: Record<string, ReactNode> = {
  "/": (
    <>
      <rect height="7" rx="1" width="7" x="3.5" y="3.5" />
      <rect height="7" rx="1" width="7" x="13.5" y="3.5" />
      <rect height="7" rx="1" width="7" x="3.5" y="13.5" />
      <rect height="7" rx="1" width="7" x="13.5" y="13.5" />
    </>
  ),
  "/imports": (
    <>
      <path d="M12 15V4" />
      <path d="m7.5 8.5 4.5-4.5 4.5 4.5" />
      <path d="M4 14v5a1 1 0 0 0 1 1h14a1 1 0 0 0 1-1v-5" />
    </>
  ),
  "/containers": (
    <>
      <rect height="12" rx="1" width="19" x="2.5" y="6" />
      <path d="M7 9v6M10.5 9v6M14 9v6M17.5 9v6" />
    </>
  ),
  "/parser-profiles": (
    <>
      <rect height="16" rx="1" width="18" x="3" y="4" />
      <path d="M3 9h18M9 9v11" />
      <path d="m12.5 15 1.75 1.75 3.25-3.5" />
    </>
  ),
  "/inventory": (
    <>
      <rect height="7" width="8" x="3" y="12" />
      <rect height="7" width="8" x="13" y="12" />
      <rect height="7" width="8" x="8" y="4" />
      <path d="M2 21h20" />
    </>
  ),
  "/load-jobs": (
    <>
      <path d="M2.5 6h11v10h-11z" />
      <path d="M13.5 9.5h4l3 3.5v3h-7" />
      <circle cx="6.5" cy="17.5" r="1.75" />
      <circle cx="17" cy="17.5" r="1.75" />
    </>
  ),
  "/reports": (
    <>
      <path d="M4 20V4" />
      <path d="M4 20h16" />
      <path d="M8.5 16v-5M13 16V7M17.5 16v-3" />
    </>
  ),
  "/pod": (
    <>
      <rect height="17" rx="1" width="14" x="5" y="4" />
      <path d="M9 2.5h6v3H9z" />
      <path d="m8.75 13 2.25 2.25 4.25-4.5" />
    </>
  ),
  "/work-hours": (
    <>
      <circle cx="12" cy="12" r="8.5" />
      <path d="M12 7v5l3.5 2" />
    </>
  ),
  "/mobile/load-jobs": (
    <>
      <rect height="19" rx="2" width="11" x="6.5" y="2.5" />
      <path d="M9.5 8v5M11.25 8v5M13 8v5M14.5 8v5" />
      <path d="M11 18.5h2" />
    </>
  ),
  "/settings": (
    <>
      <path d="M3.5 7h8M16.5 7h4M3.5 17h4M12.5 17h8" />
      <circle cx="14" cy="7" r="2.5" />
      <circle cx="10" cy="17" r="2.5" />
    </>
  ),
  "/admin/users": (
    <>
      <path d="M12 2.75 19.5 5.5v5.75c0 4.5-3.1 8.25-7.5 9.75-4.4-1.5-7.5-5.25-7.5-9.75V5.5z" />
      <circle cx="12" cy="10" r="2.25" />
      <path d="M8.5 16c.75-1.75 2-2.5 3.5-2.5s2.75.75 3.5 2.5" />
    </>
  ),
};

export const OFFICE_NAV_ICON_HREFS: readonly string[] = Object.keys(
  OFFICE_NAV_ICON_SHAPES,
);

export function OfficeNavIcon({ href }: { href: string }) {
  const shape = OFFICE_NAV_ICON_SHAPES[href];
  if (!shape) return null;

  return (
    <svg
      aria-hidden="true"
      className="office-nav-icon"
      fill="none"
      focusable="false"
      height={20}
      stroke="currentColor"
      strokeLinecap="round"
      strokeLinejoin="round"
      strokeWidth={1.75}
      viewBox="0 0 24 24"
      width={20}
    >
      {shape}
    </svg>
  );
}
