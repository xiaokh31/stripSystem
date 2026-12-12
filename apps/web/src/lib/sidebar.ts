export const SIDEBAR_COOKIE_NAME = "bestar_sidebar";

export const SIDEBAR_STATES = ["expanded", "collapsed"] as const;

export type SidebarPreference = (typeof SIDEBAR_STATES)[number];

export function normalizeSidebarPreference(
  value: string | undefined,
): SidebarPreference {
  return SIDEBAR_STATES.includes(value as SidebarPreference)
    ? (value as SidebarPreference)
    : "expanded";
}

export function nextSidebarPreference(
  current: SidebarPreference,
): SidebarPreference {
  return current === "collapsed" ? "expanded" : "collapsed";
}

export function sidebarCookieString(
  preference: SidebarPreference,
  secure: boolean,
): string {
  return `${SIDEBAR_COOKIE_NAME}=${preference}; Path=/; Max-Age=31536000; SameSite=Lax${secure ? "; Secure" : ""}`;
}

export function persistBrowserSidebar(preference: SidebarPreference): void {
  if (typeof document === "undefined") return;
  document.cookie = sidebarCookieString(
    preference,
    window.location.protocol === "https:",
  );
}
