"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import { useEffect, useState } from "react";
import { useI18n } from "@/components/i18n/i18n-provider";
import { isOfficeNavItemActive } from "./office-navigation-flow";
import { OfficeNavIcon } from "./office-nav-icons";
import { OFFICE_SIDEBAR_NAV_ID, useOfficeSidebar } from "./office-sidebar";

export interface OfficeNavItem {
  href: string;
  label: string;
}

interface RailTooltip {
  label: string;
  top: number;
}

export function OfficeNavigation({
  items,
  variant = "top",
}: {
  items: OfficeNavItem[];
  variant?: "rail" | "top";
}) {
  const pathname = usePathname();
  const { t } = useI18n();
  const { collapsed } = useOfficeSidebar();
  const [tooltip, setTooltip] = useState<RailTooltip | null>(null);
  const showTooltips = variant === "rail" && collapsed;

  useEffect(() => {
    if (!tooltip) return;
    const hide = () => setTooltip(null);
    document.addEventListener("scroll", hide, true);
    window.addEventListener("resize", hide);
    return () => {
      document.removeEventListener("scroll", hide, true);
      window.removeEventListener("resize", hide);
    };
  }, [tooltip]);

  function showTooltip(target: HTMLElement, label: string) {
    if (!showTooltips) return;
    const box = target.getBoundingClientRect();
    setTooltip({ label, top: box.top + box.height / 2 });
  }

  return (
    <nav
      aria-label={t("Office navigation")}
      className={[
        "flex gap-1",
        variant === "rail" ? "flex-col" : "overflow-x-auto",
      ].join(" ")}
      id={variant === "rail" ? OFFICE_SIDEBAR_NAV_ID : undefined}
    >
      {items.map((item) => {
        const active = isOfficeNavItemActive(pathname, item.href);
        if (variant === "top") {
          return (
            <Link
              aria-current={active ? "page" : undefined}
              className={topNavItemClassName(active)}
              href={item.href}
              key={item.href}
            >
              {item.label}
            </Link>
          );
        }

        return (
          <Link
            aria-current={active ? "page" : undefined}
            className={railNavItemClassName(active)}
            data-office-nav-href={item.href}
            href={item.href}
            key={item.href}
            onBlur={() => setTooltip(null)}
            onFocus={(event) => showTooltip(event.currentTarget, item.label)}
            onKeyDown={(event) => {
              if (event.key === "Escape") setTooltip(null);
            }}
            onMouseEnter={(event) => showTooltip(event.currentTarget, item.label)}
            onMouseLeave={() => setTooltip(null)}
          >
            <OfficeNavIcon href={item.href} />
            <span className="office-nav-label">{item.label}</span>
          </Link>
        );
      })}
      {showTooltips && tooltip ? (
        <span
          aria-hidden="true"
          className="office-nav-tooltip"
          data-office-nav-tooltip="true"
          style={{ top: tooltip.top }}
        >
          {tooltip.label}
        </span>
      ) : null}
    </nav>
  );
}

function railNavItemClassName(active: boolean): string {
  return [
    "office-nav-rail-link flex min-h-10 items-center gap-3 border-l-4 px-3 text-sm font-semibold transition-colors",
    active
      ? "border-[var(--forklift-amber)] bg-white/10 text-white"
      : "border-transparent text-zinc-200 hover:border-zinc-500 hover:bg-white/5 hover:text-white",
  ].join(" ");
}

function topNavItemClassName(active: boolean): string {
  return [
    "flex min-h-11 items-center whitespace-nowrap border-b-2 px-3 text-sm font-semibold transition-colors",
    active
      ? "border-[var(--forklift-amber)] text-white"
      : "border-transparent text-zinc-100 hover:border-zinc-300 hover:text-white",
  ].join(" ");
}
