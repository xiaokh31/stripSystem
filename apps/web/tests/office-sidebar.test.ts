import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import { OFFICE_NAV_ICON_HREFS } from "../src/components/layout/office-nav-icons";
import {
  OFFICE_NAV_ITEMS,
  visibleOfficeNavItems,
} from "../src/components/layout/office-nav-items";
import type { AuthUserResponse } from "../src/lib/api-client";
import {
  SIDEBAR_COOKIE_NAME,
  SIDEBAR_STATES,
  nextSidebarPreference,
  normalizeSidebarPreference,
  sidebarCookieString,
} from "../src/lib/sidebar";

function readSource(relativePath: string): string {
  return fs.readFileSync(path.join(process.cwd(), relativePath), "utf8");
}

function user(roles: string[], permissions: string[]): AuthUserResponse {
  return {
    email: "fixture@example.invalid",
    id: "fixture-user",
    name: "Fixture",
    permissions,
    roles,
  } as AuthUserResponse;
}

test("sidebar preference defaults to expanded and accepts only the two states", () => {
  assert.equal(SIDEBAR_COOKIE_NAME, "bestar_sidebar");
  assert.deepEqual([...SIDEBAR_STATES], ["expanded", "collapsed"]);
  assert.equal(normalizeSidebarPreference(undefined), "expanded");
  assert.equal(normalizeSidebarPreference(""), "expanded");
  assert.equal(normalizeSidebarPreference("collapsed"), "collapsed");
  assert.equal(normalizeSidebarPreference("expanded"), "expanded");
  assert.equal(normalizeSidebarPreference("COLLAPSED"), "expanded");
  assert.equal(normalizeSidebarPreference("hidden"), "expanded");
  assert.equal(nextSidebarPreference("expanded"), "collapsed");
  assert.equal(nextSidebarPreference("collapsed"), "expanded");
});

test("sidebar cookie matches the theme cookie attributes and stores only the enum", () => {
  assert.equal(
    sidebarCookieString("collapsed", false),
    "bestar_sidebar=collapsed; Path=/; Max-Age=31536000; SameSite=Lax",
  );
  assert.equal(
    sidebarCookieString("expanded", true),
    "bestar_sidebar=expanded; Path=/; Max-Age=31536000; SameSite=Lax; Secure",
  );
});

test("every one of the 12 office navigation entries has an icon", () => {
  const hrefs = OFFICE_NAV_ITEMS.map((item) => item.href);
  assert.equal(hrefs.length, 12);
  assert.equal(new Set(hrefs).size, 12);
  for (const href of hrefs) {
    assert.ok(
      OFFICE_NAV_ICON_HREFS.includes(href),
      `missing navigation icon for ${href}`,
    );
  }
  assert.deepEqual([...OFFICE_NAV_ICON_HREFS].sort(), [...hrefs].sort());
});

test("icons are inline line SVGs without a new dependency", () => {
  const icons = readSource("src/components/layout/office-nav-icons.tsx");
  assert.match(icons, /viewBox="0 0 24 24"/);
  assert.match(icons, /stroke="currentColor"/);
  assert.match(icons, /aria-hidden="true"/);
  assert.match(icons, /width=\{20\}/);
  assert.doesNotMatch(icons, /^import .* from "(?!react|\.)/m);

  const pkg = JSON.parse(readSource("package.json")) as {
    dependencies: Record<string, string>;
  };
  assert.deepEqual(Object.keys(pkg.dependencies).sort(), [
    "jsqr",
    "next",
    "react",
    "react-dom",
  ]);
});

test("permission filtering keeps the same entries per role", () => {
  const admin = visibleOfficeNavItems(user(["ADMIN"], []));
  assert.equal(admin.length, 12);

  const operator = visibleOfficeNavItems(
    user(["WAREHOUSE_OPERATOR"], ["scan.create"]),
  ).map((item) => item.href);
  assert.deepEqual(operator, ["/", "/mobile/load-jobs", "/settings"]);

  const office = visibleOfficeNavItems(
    user(["OFFICE"], ["imports.read", "containers.read", "inventory.read"]),
  ).map((item) => item.href);
  assert.deepEqual(office, [
    "/",
    "/imports",
    "/containers",
    "/inventory",
    "/reports",
    "/settings",
  ]);
});

test("shell renders the server sidebar state with one shared width variable", () => {
  const layout = readSource("src/app/layout.tsx");
  assert.match(layout, /normalizeSidebarPreference\(\s*cookieStore\.get\(SIDEBAR_COOKIE_NAME\)\?\.value/);
  assert.match(layout, /sidebar=\{sidebar\}/);

  const frame = readSource("src/components/layout/office-sidebar.tsx");
  assert.match(frame, /data-sidebar=\{/);
  assert.match(frame, /aria-expanded=\{/);
  assert.match(frame, /aria-controls=\{OFFICE_SIDEBAR_NAV_ID\}/);
  assert.match(frame, /persistBrowserSidebar\(next\)/);
  assert.doesNotMatch(frame, /window\.location\.(?:reload|assign|replace)|router\.refresh/);

  const globals = readSource("src/app/globals.css");
  assert.match(globals, /--office-sidebar-width:\s*16rem;/);
  assert.match(
    globals,
    /\[data-sidebar="collapsed"\]\s*{[^}]*--office-sidebar-width:\s*4rem;/,
  );
  assert.match(
    globals,
    /@media \(prefers-reduced-motion: reduce\)\s*{[^}]*\.office-sidebar-rail,[^}]*transition:\s*none/,
  );

  const shell = readSource("src/components/layout/office-shell.tsx");
  assert.match(shell, /lg:pl-\[var\(--office-sidebar-width\)\]/);
  assert.match(shell, /w-\[var\(--office-sidebar-width\)\]/);
  assert.doesNotMatch(shell, /lg:pl-64|\bw-64\b/);
});
