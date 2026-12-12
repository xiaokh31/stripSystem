import type { ReactNode } from "react";
import { LogoutButton } from "@/components/auth/logout-button";
import { BrandLogo } from "@/components/brand/brand-logo";
import { StatusPill } from "@/components/dashboard";
import { LanguageSwitcher } from "@/components/i18n/language-switcher";
import { InventorySyncRefreshListener } from "@/components/inventory/inventory-sync-refresh";
import { OperationalClock } from "@/components/layout/operational-clock";
import { ThemeControl } from "@/components/layout/theme-control";
import type { AuthUserResponse } from "@/lib/api-client";
import { OPERATIONAL_TIME_ZONE_LABEL } from "@/lib/date-time";
import type { Locale } from "@/lib/i18n/catalog";
import type { ThemePreference } from "@/lib/theme";
import { healthStatusLabel, roleDisplayLabel } from "@/lib/i18n/status-labels";
import type { SidebarPreference } from "@/lib/sidebar";
import { createTranslator, type Translator } from "@/lib/i18n/translator";
import { visibleOfficeNavItems } from "./office-nav-items";
import { OfficeNavigation, type OfficeNavItem } from "./office-navigation";
import { OfficeShellFrame, OfficeSidebarToggle } from "./office-sidebar";

export interface OfficeShellHealth {
  apiStatus: "degraded" | "down" | "ok";
  databaseStatus: "down" | "unknown" | "up";
  version?: string;
  serverTime: string;
}

export function OfficeShell({
  children,
  currentUser,
  health,
  locale,
  sidebar,
  theme,
}: {
  children: ReactNode;
  currentUser: AuthUserResponse | null;
  health: OfficeShellHealth;
  locale: Locale;
  sidebar: SidebarPreference;
  theme: ThemePreference;
}) {
  const { t } = createTranslator(locale);
  const visibleItems = currentUser ? visibleNavItems(currentUser, t) : [];

  return (
    <OfficeShellFrame initialSidebar={sidebar}>
      {currentUser ? <InventorySyncRefreshListener /> : null}
      {currentUser ? (
        <aside
          className="office-sidebar-rail fixed inset-y-0 left-0 z-40 hidden w-[var(--office-sidebar-width)] flex-col border-r border-black/20 bg-[var(--dock-steel)] text-white lg:flex"
          data-office-sidebar="true"
        >
          <div
            className="overflow-hidden border-b border-white/10 px-3 py-4"
            data-shell-brand="desktop-rail"
          >
            <div className="office-sidebar-expanded-only">
              <BrandLogo
                accessibility="meaningful"
                accessibleName="Bestar Service CCA"
                locale={locale}
                preload
                variant="onDark"
              />
              <p className="font-control mt-3 text-sm font-semibold text-zinc-200">
                {t("Manifest Control Room")}
              </p>
            </div>
            <div className="office-sidebar-collapsed-only">
              <BrandLogo
                accessibility="meaningful"
                accessibleName="Bestar Service CCA"
                locale={locale}
                variant="icon"
              />
            </div>
          </div>
          <div className="min-h-0 flex-1 overflow-y-auto overflow-x-hidden px-3 py-2">
            <OfficeNavigation items={visibleItems} variant="rail" />
          </div>
          <div className="border-t border-white/10 px-3">
            <OfficeSidebarToggle />
          </div>
          <div className="office-sidebar-expanded-only overflow-hidden border-t border-white/10 px-4 py-4 text-xs text-zinc-300">
            <p className="font-semibold uppercase">{t("Operational profile")}</p>
            <p className="mt-1 font-data" data-i18n-ignore="true">
              {OPERATIONAL_TIME_ZONE_LABEL}
            </p>
          </div>
        </aside>
      ) : null}

      <div
        className={
          currentUser
            ? "office-shell-content min-h-screen min-w-0 lg:pl-[var(--office-sidebar-width)]"
            : "min-h-screen min-w-0"
        }
        data-office-shell-content="true"
      >
        <header className="sticky top-0 z-30 border-b border-[var(--line-soft)] bg-[var(--dock-steel)] text-white shadow-sm">
          <div className="flex w-full flex-col">
            <div className="flex flex-wrap items-center justify-between gap-3 px-4 py-3 sm:px-6 lg:px-8">
              <div
                className={currentUser ? "min-w-0 lg:hidden" : "min-w-0"}
                data-shell-brand="top"
              >
                <BrandLogo
                  accessibility="meaningful"
                  accessibleName="Bestar Service CCA"
                  locale={locale}
                  responsiveCompact
                  variant="onDark"
                />
                <p className="font-control mt-2 text-sm font-semibold text-zinc-200 sm:hidden">
                  {t("Manifest Control Room")}
                </p>
                <p className="font-control mt-2 hidden text-sm font-semibold text-zinc-200 sm:block">
                  {t("Warehouse Office")}
                </p>
              </div>

              <div
                className="flex min-w-0 flex-1 flex-wrap items-center justify-end gap-2"
                data-shell-actions="true"
              >
                <OperationalStatus health={health} locale={locale} />
                <UserCluster currentUser={currentUser} locale={locale} />
                <ThemeControl initialTheme={theme} />
                <LanguageSwitcher />
                {currentUser ? (
                  <LogoutButton />
                ) : (
                  <a
                    className="inline-flex min-h-9 items-center border border-white/20 bg-white px-3 text-xs font-semibold uppercase text-[var(--surface-action-foreground)] hover:bg-zinc-100"
                    href="/login"
                  >
                    {t("Sign in")}
                  </a>
                )}
              </div>
            </div>
            {currentUser ? (
              <div className="border-t border-white/10 px-2 lg:hidden">
                <OfficeNavigation items={visibleItems} />
              </div>
            ) : null}
          </div>
        </header>
        {children}
      </div>
    </OfficeShellFrame>
  );
}

function OperationalStatus({
  health,
  locale,
}: {
  health: OfficeShellHealth;
  locale: Locale;
}) {
  const { t } = createTranslator(locale);
  const apiTone = health.apiStatus === "ok" ? "success" : "warning";
  const databaseTone = health.databaseStatus === "up" ? "success" : "danger";
  return (
    <div className="hidden flex-wrap items-center gap-2 xl:flex">
      <div className="border border-white/10 bg-white/5 px-3 py-2 text-xs">
        <p className="font-semibold text-zinc-300">
          {t("Operational time")}
        </p>
        <OperationalClock initialIso={health.serverTime} />
      </div>
      <div className="border border-white/10 bg-white/5 px-3 py-2 text-xs">
        <p className="font-semibold text-zinc-300">{t("Time zone")}</p>
        <p className="font-data mt-1" data-i18n-ignore="true">
          {OPERATIONAL_TIME_ZONE_LABEL}
        </p>
      </div>
      <StatusPill
        label={healthStatusLabel(health.apiStatus, locale)}
        title={t("API status")}
        tone={apiTone}
      />
      <StatusPill
        label={healthStatusLabel(health.databaseStatus, locale)}
        title={t("Database status")}
        tone={databaseTone}
      />
    </div>
  );
}

function UserCluster({
  currentUser,
  locale,
}: {
  currentUser: AuthUserResponse | null;
  locale: Locale;
}) {
  const { t } = createTranslator(locale);
  if (!currentUser) {
    return (
      <div
        className="hidden border border-white/10 bg-white/5 px-3 py-2 text-xs sm:block"
        data-shell-user-cluster="anonymous"
      >
        <p className="font-semibold text-zinc-300">{t("Current user")}</p>
        <p className="mt-1">{t("No active session")}</p>
      </div>
    );
  }

  const userName = currentUser.name ?? currentUser.email ?? currentUser.id;

  return (
    <div
      className="min-w-0 border border-white/10 bg-white/5 px-3 py-2 text-xs"
      data-shell-user-cluster="authenticated"
    >
      <p className="font-semibold text-zinc-300">{t("Current user")}</p>
      <p
        className="mt-1 max-w-48 break-words font-semibold"
        data-i18n-ignore="true"
        title={userName}
      >
        {userName}
      </p>
      <div className="mt-2 flex max-w-72 flex-wrap gap-1">
        {currentUser.roles.map((role) => (
          <span
            className="border border-white/15 bg-black/10 px-1.5 py-0.5 text-[11px] font-semibold uppercase text-zinc-100"
            key={role}
            title={roleDisplayLabel(role, locale)}
          >
            {roleDisplayLabel(role, locale)}
          </span>
        ))}
      </div>
    </div>
  );
}

function visibleNavItems(
  user: AuthUserResponse,
  t: Translator["t"],
): OfficeNavItem[] {
  return visibleOfficeNavItems(user).map(({ href, label }) => ({
    href,
    label: t(label),
  }));
}
