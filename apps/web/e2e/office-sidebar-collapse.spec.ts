import { mkdir } from "node:fs/promises";
import path from "node:path";
import {
  expect,
  test,
  type BrowserContext,
  type Page,
} from "@playwright/test";
import {
  configureBrowserActor,
  E2E_BASE_URL,
  ensureTestUser,
  expectNoPageError,
  loginThroughApi,
  loginWithCredentials,
} from "./helpers";

// WEB-OPS-11: collapsible desktop office rail. Run alone (login limit 10/60 s).
const OUTPUT_DIR = "test-results/web-ops-11";
const ORIGIN = new URL(E2E_BASE_URL).origin;
const EXPANDED_WIDTH = 256;
const COLLAPSED_WIDTH = 64;

type Locale = "en" | "zh-CN";
type Theme = "dark" | "light";

const copy = {
  en: { collapse: "Collapse menu", expand: "Expand menu", inventory: "Inventory" },
  "zh-CN": { collapse: "收起菜单", expand: "展开菜单", inventory: "库存" },
} as const;

test("desktop rail collapses to an icon rail, persists by cookie and renders server-side", async ({
  browser,
  page,
  request,
}) => {
  test.setTimeout(300_000);
  await mkdir(path.resolve(OUTPUT_DIR), { recursive: true });
  const pageErrors: string[] = [];
  page.on("pageerror", (error) => pageErrors.push(error.message));

  const adminToken = await loginThroughApi(page, request);
  await setPresentation(page.context(), "en", "light");
  await page.context().clearCookies({ name: "bestar_sidebar" });

  // AC1: default expanded, toggle to collapsed and back at 1366.
  await page.setViewportSize({ height: 768, width: 1366 });
  await page.goto("/containers");
  await expectRail(page, EXPANDED_WIDTH);
  const adminExpandedLinks = await railLinkHrefs(page);
  // The toggle must not push the last entry out of view on a 768px-high screen.
  expect(
    await page.locator("#office-sidebar-nav").evaluate((nav) => {
      const scroller = nav.parentElement as HTMLElement;
      return scroller.scrollHeight - scroller.clientHeight;
    }),
  ).toBeLessThanOrEqual(0);
  const toggle = page.getByRole("button", { name: "Collapse menu" });
  await expect(toggle).toHaveAttribute("aria-expanded", "true");
  await expect(toggle).toHaveAttribute("aria-controls", "office-sidebar-nav");
  await toggle.click();
  await expectRail(page, COLLAPSED_WIDTH);
  const expandToggle = page.getByRole("button", { name: "Expand menu" });
  await expect(expandToggle).toHaveAttribute("aria-expanded", "false");
  expect(await sidebarCookie(page.context())).toBe("collapsed");

  // AC6: the same entries in both states.
  expect(await railLinkHrefs(page)).toEqual(adminExpandedLinks);

  // AC4: active entry, hover and keyboard tooltip, navigation by icon.
  const rail = page.locator('[data-office-sidebar="true"]');
  const containersLink = rail.getByRole("link", { name: "Containers" });
  await expect(containersLink).toHaveAttribute("aria-current", "page");
  await rail.getByRole("link", { name: "Inventory" }).hover();
  await expect(page.locator("[data-office-nav-tooltip]")).toHaveText("Inventory");
  await page.mouse.move(900, 500);
  await expect(page.locator("[data-office-nav-tooltip]")).toHaveCount(0);
  await expandToggle.focus();
  await page.keyboard.press("Shift+Tab");
  await expect(page.locator("[data-office-nav-tooltip]")).toBeVisible();
  await rail.getByRole("link", { name: "Inventory" }).click();
  await expect(page).toHaveURL(/\/inventory/);
  await expect(rail.getByRole("link", { name: "Inventory" }))
    .toHaveAttribute("aria-current", "page");

  // AC4: every icon navigates, is highlighted and shows its localized name.
  await setPresentation(page.context(), "zh-CN", "light");
  await page.goto("/");
  await expectRail(page, COLLAPSED_WIDTH);
  for (const href of adminExpandedLinks) {
    const link = rail.locator(`a[data-office-nav-href="${href}"]`);
    const name = (await link.textContent())?.trim() ?? "";
    expect(name).not.toBe("");
    await page.mouse.move(900, 500);
    await link.hover();
    await expect(page.locator("[data-office-nav-tooltip]")).toHaveText(name);
    await link.click();
    await expect(link).toHaveAttribute("aria-current", "page");
    await expect(rail.locator('a[aria-current="page"]')).toHaveCount(1);
    await expectRail(page, COLLAPSED_WIDTH);
  }
  await expect(rail.getByRole("link", { name: "库存" })).toBeVisible();
  await setPresentation(page.context(), "en", "light");

  // AC2: the cookie is persistent (one year), not a session cookie.
  const stored = (await page.context().cookies())
    .find((cookie) => cookie.name === "bestar_sidebar");
  expect(stored?.expires ?? -1).toBeGreaterThan(Date.now() / 1000 + 300 * 86_400);

  // AC2: survives reload and navigation.
  await page.reload();
  await expectRail(page, COLLAPSED_WIDTH);
  await page.goto("/");
  await expectRail(page, COLLAPSED_WIDTH);

  // AC5: keyboard operation with a visible focus ring.
  await expandToggle.focus();
  expect(
    await expandToggle.evaluate((el) => getComputedStyle(el).outlineStyle),
  ).not.toBe("none");
  await page.keyboard.press("Enter");
  await expectRail(page, EXPANDED_WIDTH);
  await page.keyboard.press("Space");
  await expectRail(page, COLLAPSED_WIDTH);

  // AC3: no flash — server HTML with JavaScript disabled is already collapsed.
  const noJsContext = await browser.newContext({
    javaScriptEnabled: false,
    storageState: await page.context().storageState(),
    viewport: { height: 768, width: 1366 },
  });
  try {
    const noJsPage = await noJsContext.newPage();
    const response = await noJsPage.goto("/");
    const html = (await response?.text()) ?? "";
    expect(html).toContain('data-sidebar="collapsed"');
    await expectRail(noJsPage, COLLAPSED_WIDTH);
  } finally {
    await noJsContext.close();
  }

  // AC2: clearing the cookie returns to expanded.
  await page.context().clearCookies({ name: "bestar_sidebar" });
  await page.reload();
  await expectRail(page, EXPANDED_WIDTH);

  // AC9: no width transition with reduced motion.
  await page.emulateMedia({ reducedMotion: "reduce" });
  expect(
    await page
      .locator('[data-office-sidebar="true"]')
      .evaluate((el) => getComputedStyle(el).transitionProperty === "none" ||
        getComputedStyle(el).transitionDuration === "0s"),
  ).toBe(true);
  await page.emulateMedia({ reducedMotion: "no-preference" });

  // AC8: screenshot matrix.
  for (const width of [1366, 1920]) {
    for (const theme of ["light", "dark"] as const) {
      for (const locale of ["en", "zh-CN"] as const) {
        for (const state of ["expanded", "collapsed"] as const) {
          await setPresentation(page.context(), locale, theme, state);
          await page.setViewportSize({ height: width === 1366 ? 768 : 1080, width });
          await page.goto("/inventory");
          await expectRail(page, state === "collapsed" ? COLLAPSED_WIDTH : EXPANDED_WIDTH);
          await expect(page.getByRole("button", {
            name: state === "collapsed" ? copy[locale].expand : copy[locale].collapse,
          })).toBeVisible();
          await expect(
            page.locator('[data-office-sidebar="true"]')
              .getByRole("link", { name: copy[locale].inventory }),
          ).toHaveAttribute("aria-current", "page");
          await expectNoPageError(page);
          await assertNoDocumentOverflow(page);
          await page.screenshot({
            path: `${OUTPUT_DIR}/inventory-${locale}-${theme}-${width}-${state}.png`,
          });
        }
      }
    }
  }

  // Rule 9: dense workspaces stay within the page in both states.
  for (const route of ["/containers", "/pod", "/pod/new", "/work-hours"]) {
    for (const state of ["expanded", "collapsed"] as const) {
      await setPresentation(page.context(), "en", "light", state);
      await page.setViewportSize({ height: 768, width: 1366 });
      await page.goto(route);
      await expectRail(page, state === "collapsed" ? COLLAPSED_WIDTH : EXPANDED_WIDTH);
      await expectNoPageError(page);
      await assertNoDocumentOverflow(page);
      await page.screenshot({
        path: `${OUTPUT_DIR}/workspace${route.replaceAll("/", "-")}-${state}.png`,
      });
    }
  }

  // AC7: below lg there is no rail and no toggle, even with a collapsed cookie.
  for (const [width, height] of [[390, 844], [768, 1024]] as const) {
    await setPresentation(page.context(), "en", "light", "collapsed");
    await page.setViewportSize({ height, width });
    await page.goto("/");
    await expect(page.locator('[data-office-sidebar="true"]')).toBeHidden();
    await expect(page.locator("[data-office-sidebar-toggle]")).toBeHidden();
    await expect(page.locator('[data-shell-brand="top"]')).toBeVisible();
    const content = page.locator('[data-office-shell-content="true"]');
    expect(await content.evaluate((el) => getComputedStyle(el).paddingLeft)).toBe("0px");
    await assertNoDocumentOverflow(page);
    await page.screenshot({ path: `${OUTPUT_DIR}/dashboard-en-light-${width}-top-nav.png` });
  }

  // AC6: a non-admin role sees the same filtered entries in both states.
  const officeUser = await ensureTestUser(request, adminToken, {
    email: "e2e-web-ops-11-office@example.invalid",
    name: "E2E WEB-OPS-11 Office",
    password: `E2E-${Date.now()}-web-ops-11`,
    roleCodes: ["OFFICE"],
  });
  await configureBrowserActor(page.context(), null);
  await loginWithCredentials(page, request, officeUser);
  await page.setViewportSize({ height: 768, width: 1366 });
  await setPresentation(page.context(), "en", "light", "expanded");
  await page.goto("/");
  const officeExpanded = await railLinkHrefs(page);
  expect(officeExpanded).not.toContain("/admin/users");
  await setPresentation(page.context(), "en", "light", "collapsed");
  await page.reload();
  await expectRail(page, COLLAPSED_WIDTH);
  expect(await railLinkHrefs(page)).toEqual(officeExpanded);

  expect(pageErrors, "Shell page errors").toEqual([]);
});

async function expectRail(page: Page, width: number): Promise<void> {
  const rail = page.locator('[data-office-sidebar="true"]');
  await expect(rail).toBeVisible();
  await expect
    .poll(async () => Math.round((await rail.boundingBox())?.width ?? 0))
    .toBe(width);
  const content = page.locator('[data-office-shell-content="true"]');
  await expect
    .poll(() => content.evaluate((el) => parseFloat(getComputedStyle(el).paddingLeft)))
    .toBe(width);
}

async function railLinkHrefs(page: Page): Promise<string[]> {
  return page
    .locator('[data-office-sidebar="true"] a[data-office-nav-href]')
    .evaluateAll((links) =>
      links.map((link) => link.getAttribute("data-office-nav-href") ?? ""),
    );
}

async function sidebarCookie(context: BrowserContext): Promise<string | undefined> {
  return (await context.cookies()).find((cookie) => cookie.name === "bestar_sidebar")
    ?.value;
}

async function assertNoDocumentOverflow(page: Page): Promise<void> {
  expect(
    await page.evaluate(
      () => document.documentElement.scrollWidth <= window.innerWidth + 1,
    ),
  ).toBe(true);
}

async function setPresentation(
  context: BrowserContext,
  locale: Locale,
  theme: Theme,
  sidebar?: "collapsed" | "expanded",
): Promise<void> {
  await context.addCookies([
    { name: "bestar_locale", sameSite: "Lax" as const, url: ORIGIN, value: locale },
    { name: "bestar_theme", sameSite: "Lax" as const, url: ORIGIN, value: theme },
    ...(sidebar
      ? [{ name: "bestar_sidebar", sameSite: "Lax" as const, url: ORIGIN, value: sidebar }]
      : []),
  ]);
}
