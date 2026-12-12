"use client";

import { createContext, useContext, useState, type ReactNode } from "react";
import { useI18n } from "@/components/i18n/i18n-provider";
import {
  nextSidebarPreference,
  persistBrowserSidebar,
  type SidebarPreference,
} from "@/lib/sidebar";

export const OFFICE_SIDEBAR_NAV_ID = "office-sidebar-nav";

interface OfficeSidebarState {
  collapsed: boolean;
  toggle: () => void;
}

const OfficeSidebarContext = createContext<OfficeSidebarState>({
  collapsed: false,
  toggle: () => undefined,
});

export function useOfficeSidebar(): OfficeSidebarState {
  return useContext(OfficeSidebarContext);
}

// Holds the desktop rail state. The server renders `data-sidebar` from the
// `bestar_sidebar` cookie, so the first HTML already has the right rail width
// and content offset; a toggle updates the DOM first and then the cookie.
export function OfficeShellFrame({
  children,
  initialSidebar,
}: {
  children: ReactNode;
  initialSidebar: SidebarPreference;
}) {
  const [sidebar, setSidebar] = useState<SidebarPreference>(initialSidebar);

  function toggle() {
    const next = nextSidebarPreference(sidebar);
    setSidebar(next);
    persistBrowserSidebar(next);
  }

  return (
    <OfficeSidebarContext.Provider
      value={{ collapsed: sidebar === "collapsed", toggle }}
    >
      <div
        className="min-h-screen bg-[var(--background)] text-[var(--foreground)]"
        data-office-shell="true"
        data-sidebar={sidebar}
      >
        {children}
      </div>
    </OfficeSidebarContext.Provider>
  );
}

export function OfficeSidebarToggle() {
  const { t } = useI18n();
  const { collapsed, toggle } = useOfficeSidebar();
  const label = collapsed ? t("Expand menu") : t("Collapse menu");

  return (
    <button
      aria-controls={OFFICE_SIDEBAR_NAV_ID}
      aria-expanded={!collapsed}
      aria-label={label}
      className="office-sidebar-toggle"
      data-office-sidebar-toggle="true"
      data-tooltip={label}
      onClick={toggle}
      type="button"
    >
      <svg
        aria-hidden="true"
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
        <rect height="16" rx="1" width="18" x="3" y="4" />
        <path d="M9 4v16" />
        <path d={collapsed ? "m13.5 9.5 2.5 2.5-2.5 2.5" : "m16 9.5-2.5 2.5 2.5 2.5"} />
      </svg>
      <span className="office-sidebar-toggle-label" aria-hidden="true">
        {label}
      </span>
    </button>
  );
}
