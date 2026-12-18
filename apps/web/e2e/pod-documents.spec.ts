import { spawnSync } from "node:child_process";
import { existsSync, readFileSync, rmSync } from "node:fs";
import path from "node:path";
import {
  expect,
  test,
  type APIRequestContext,
  type Page,
  type TestInfo,
} from "@playwright/test";
import { purgeDeletedImports } from "./fixtures/db-fixture";
import {
  E2E_BASE_URL,
  authHeaders,
  ensureTestUser,
  expectNoPageError,
  loginForAccessToken,
  loginWithCredentials,
} from "./helpers";
import {
  createDerivedSampleWorkbook,
  uniquePolicyContainerNo,
} from "./real-workbook-fixture";

/**
 * AMZ-POD-06 POD composer, print and archive Web against the full Docker stack
 * (nginx, API, BullMQ, real renderer). Inputs are two real unloading plans whose
 * only change is a per-run container number; the Fulfillment Center is the local
 * row with the plans' code or a synthetic row this run creates. Cleanup removes
 * exactly this run's PODs, files, pay containers, imports and the synthetic FC.
 * Assertions never print FBA IDs, Ref#, addresses or real container numbers.
 */

const FC_CODE = "YEG2";
const SAMPLES = [
  { file: "TEMU7148593 UNLOADING PLAN.xlsx", containerNo: "TEMU7148593" },
  { file: "TXGU8484260 UNLOADING PLAN.xlsx", containerNo: "TXGU8484260" },
] as const;

const officeUser = {
  email: "e2e-pod-documents-office@bestarcca.com",
  name: "E2E POD Documents Office",
  password: "Bestar-E2E-Pod-Documents-Office-123!",
  roleCodes: ["OFFICE"],
};
const managerUser = {
  email: "e2e-pod-documents-manager@bestarcca.com",
  name: "E2E POD Documents Manager",
  password: "Bestar-E2E-Pod-Documents-Manager-123!",
  roleCodes: ["WAREHOUSE_MANAGER"],
};
const warehouseUser = {
  email: "e2e-pod-documents-warehouse@bestarcca.com",
  name: "E2E POD Documents Warehouse",
  password: "Bestar-E2E-Pod-Documents-Warehouse-123!",
  roleCodes: ["WAREHOUSE"],
};
const hrManagerUser = {
  email: "e2e-pod-documents-hr@bestarcca.com",
  name: "E2E POD Documents HR",
  password: "Bestar-E2E-Pod-Documents-Hr-123!",
  roleCodes: ["HR_MANAGER"],
};

interface RunContainer {
  id: string;
  containerNo: string;
}

const importIds: string[] = [];
const containerIds: string[] = [];
const payContainerIds: string[] = [];
let createdFcId: string | null = null;
let voidedPod: { id: string; podNumber: string; containers: RunContainer[] } | null = null;

test.describe.configure({ mode: "serial" });

test.afterAll(async ({ request }) => {
  await cleanup(request);
});

for (const locale of ["en", "zh-CN"] as const) {
  test(`office composes, generates, prints, revises, reprints and voids a POD (${locale})`, async ({
    page,
    request,
  }, testInfo) => {
    test.setTimeout(600_000);
    await page.setViewportSize({ width: 1366, height: 900 });
    const diagnostics = attachDiagnostics(page);
    const containers = await prepareContainers(request, testInfo);
    const [a, b] = containers;
    await loginWithCredentials(page, request, officeUser);
    await setCookies(page, { locale, theme: "light" });
    const copy = COPY[locale];

    // List → new.
    await page.goto("/pod");
    await expect(page.getByRole("heading", { level: 1, name: copy.listTitle })).toBeVisible();
    await expect(page.locator('[data-pod-subnav="true"]')).toBeVisible();
    await page.locator('[data-pod-new="true"]').click();
    await expect(page).toHaveURL(/\/pod\/new$/);
    await expect(page.getByRole("heading", { level: 1, name: copy.newTitle })).toBeVisible();

    // Choose the Fulfillment Center by code search.
    await page.locator('input[name="fcSearch"]').fill(FC_CODE.toLowerCase());
    await page.locator('select[name="fulfillmentCenterId"]').selectOption({ label: FC_CODE });

    // Add two containers; lines arrive grouped and ticked.
    const cardA = await addContainer(page, a.containerNo);
    await expect(page.locator('[data-pod-fc-locked="true"]')).toBeVisible();
    const cardB = await addContainer(page, b.containerNo);
    const systemA = Number(await cardA.locator("[data-pod-system-pallets]").getAttribute("data-pod-system-pallets"));
    const defaultA = Number(await cardA.locator("[data-pod-default-pallets]").getAttribute("data-pod-default-pallets"));
    expect(defaultA).toBe(systemA);
    expect(await cardA.locator("[data-pod-used-pallets]").getAttribute("data-pod-used-pallets")).toBe("0");
    const linesB = await cardB.locator("tr[data-pod-line]").count();
    expect(linesB).toBeGreaterThan(1);
    expect(await cardB.locator('tr[data-pod-line-selected="false"]').count()).toBe(0);

    // Adding the same container again is refused with a localized message.
    await page.locator('input[name="containerNo"]').fill(a.containerNo.toLowerCase());
    await page.getByRole("button", { name: copy.addContainer, exact: true }).click();
    await expect(page.locator('[data-pod-add-error="POD_CONTAINER_ALREADY_ADDED"]')).toBeVisible();
    await page.locator('input[name="containerNo"]').fill("");

    // Untick one line of B; the live count follows.
    const selectedBefore = Number(
      await page.locator("[data-pod-selected-lines]").getAttribute("data-pod-selected-lines"),
    );
    await cardB.locator("tr[data-pod-line]").first().getByRole("checkbox").uncheck();
    await expect(page.locator("[data-pod-selected-lines]")).toHaveAttribute(
      "data-pod-selected-lines",
      String(selectedBefore - 1),
    );

    // Change A's pallet count; it is flagged as manually adjusted.
    const palletsA = defaultA > 0 ? defaultA - 1 : defaultA + 1;
    await cardA.locator(`input[name="pallets-${a.containerNo}"]`).fill(String(palletsA));
    await expect(cardA.locator('[data-pod-pallet-adjusted="true"]')).toBeVisible();

    // ISA, appointment and the default printed time text.
    await page.locator('input[name="isaId"]').fill("8800112233");
    await page.locator('input[name="appointmentAt"]').fill("2026-12-20T09:30");
    const deliveryText = page.locator("#pod-delivery-text");
    await expect(deliveryText).toHaveValue("12/20/2026 09:30 MDT");
    await deliveryText.fill("12/20/2026 AM");
    await expect(deliveryText).toHaveAttribute("data-pod-delivery-custom", "true");
    await page.getByRole("button", { name: copy.restoreDefault }).click();
    await expect(deliveryText).toHaveValue("12/20/2026 09:30 MDT");
    await expectNoHorizontalPageOverflow(page);
    await expectSingleLanguage(page, locale);

    // Save → detail; generation runs on the queue.
    await page.locator('[data-pod-save="true"]').click();
    await page.waitForURL(/\/pod\/(?!new)[a-z0-9]+$/, { timeout: 30_000 });
    const podId = page.url().split("/pod/")[1]!;
    const detail = page.locator("[data-pod-detail]");
    const podNumber = (await detail.getAttribute("data-pod-detail"))!;
    expect(podNumber).toMatch(/^POD-\d{6}$/);
    await expectGenerated(page, 1);

    // Server totals: A carries the adjusted pallets.
    const saved = await apiJson<{
      currentRevision: { containers: Array<{ containerNo: string; palletCount: number; palletOverride: number | null; lines: unknown[] }> };
    }>(request, `/api/pod-documents/${podId}`, await officeToken(request));
    const savedA = saved.currentRevision.containers.find((item) => item.containerNo === a.containerNo)!;
    const savedB = saved.currentRevision.containers.find((item) => item.containerNo === b.containerNo)!;
    expect(savedA.palletCount).toBe(palletsA);
    expect(savedA.palletOverride).toBe(palletsA);
    expect(savedB.lines).toHaveLength(linesB - 1);

    // Print: the stored PDF is fetched, the request recorded and the print dialog opened.
    await expect(page.locator('[data-pod-xlsx-note="true"]')).toBeVisible();
    await printRevision(page, '[data-pod-print="1"]', 1);
    await expect(page.locator('[data-pod-print-events="1"]')).toBeVisible();
    await expectDownload(page, '[data-pod-download-pdf="1"]', /\.pdf$/i);
    await expectDownload(page, '[data-pod-download-xlsx="1"]', /\.xlsx$/i);
    await expectSingleLanguage(page, locale);

    // Edit → revision 2, prefilled from revision 1.
    await page.locator('[data-pod-edit="true"]').click();
    await expect(page).toHaveURL(new RegExp(`/pod/${podId}/edit$`));
    const editA = page.locator(`[data-pod-container="${a.containerNo}"]`);
    const editB = page.locator(`[data-pod-container="${b.containerNo}"]`);
    await expect(editA.locator('[data-pod-pallet-adjusted="true"]')).toBeVisible();
    await expect(editB.locator("tr[data-pod-line]").first()).toHaveAttribute("data-pod-line-selected", "false");
    await expect(page.locator("#pod-delivery-text")).toHaveValue("12/20/2026 09:30 MDT");
    const cartonsInput = editA.locator('tr[data-pod-line] [data-pod-field="cartons"] input').first();
    const sourceCartons = Number(await cartonsInput.inputValue());
    await cartonsInput.fill(String(sourceCartons + 1));
    await expect(editA.locator('[data-pod-field="cartons"][data-pod-field-changed="true"]')).toHaveCount(1);
    await expectSingleLanguage(page, locale);
    await page.locator('[data-pod-save="true"]').click();
    await page.waitForURL(new RegExp(`/pod/${podId}$`), { timeout: 30_000 });
    await expectGenerated(page, 2);
    await expect(page.locator('[data-pod-revisions="2"]')).toBeVisible();

    // Reprint revision 1 from the history.
    await printRevision(page, '[data-pod-reprint="1"]', 1);
    await expect(page.locator('[data-pod-print-events="2"]')).toBeVisible();

    // Another POD for the same container: duplicate FBA warning and decremented default.
    await page.goto("/pod/new");
    await page.locator('select[name="fulfillmentCenterId"]').selectOption({ label: FC_CODE });
    const againA = await addContainer(page, a.containerNo);
    await expect(againA.locator("[data-pod-used-pallets]")).toHaveAttribute("data-pod-used-pallets", String(palletsA));
    await expect(againA.locator("[data-pod-default-pallets]")).toHaveAttribute(
      "data-pod-default-pallets",
      String(Math.max(0, systemA - palletsA)),
    );
    const duplicate = againA.locator('[data-pod-warning="POD_FBA_ON_OTHER_POD"]').first();
    await expect(duplicate).toBeVisible();
    await expect(duplicate).toContainText(copy.alreadyOnPod);
    await expect(duplicate.getByRole("link", { name: podNumber })).toHaveAttribute(
      "href",
      `/pod?podNumber=${podNumber}`,
    );
    await expectSingleLanguage(page, locale);

    // Void with reason and a second confirmation.
    await page.goto(`/pod/${podId}`);
    await page.locator('[data-pod-void-open="true"]').click();
    const voidForm = page.locator('[data-pod-void-form="true"]');
    await voidForm.locator('textarea[name="voidReason"]').fill("E2E duplicate trip");
    await voidForm.locator('button[type="submit"]').click();
    await expect(voidForm.locator('[data-pod-void-confirm="true"]')).toContainText(podNumber);
    await voidForm.locator('[data-pod-void-confirm="true"] button').first().click();
    await expect(page.locator('[data-pod-voided="true"]')).toBeVisible();
    await expect(page.locator("[data-pod-detail]")).toHaveAttribute("data-pod-status", "VOIDED");
    await expect(page.locator('[data-pod-edit="true"]')).toHaveCount(0);
    await expect(page.locator("[data-pod-print]")).toHaveCount(0);
    await expect(page.locator('[data-pod-audit-event="VOIDED"]')).toHaveCount(1);
    await expectSingleLanguage(page, locale);

    // Archive: filters find the voided POD and mark it.
    await page.goto(`/pod?podNumber=${podNumber}&containerNo=${a.containerNo}&status=VOIDED`);
    const row = page.locator(`[data-pod-row="${podNumber}"]`);
    await expect(row).toHaveAttribute("data-pod-row-status", "VOIDED");
    await expect(page.locator("[data-pod-list-total]")).toHaveAttribute("data-pod-list-total", "1");
    await page.goto(`/pod?podNumber=${podNumber}&status=ACTIVE`);
    await expect(page.locator('[data-pod-list-empty="true"]')).toBeVisible();
    await expectSingleLanguage(page, locale);
    await expectNoPageError(page);

    voidedPod = { id: podId, podNumber, containers };
    diagnostics.expectClean();
  });
}

test("five roles see the POD menu, pages and actions their permissions allow (AMZ-POD-07)", async ({
  page,
  request,
}) => {
  test.setTimeout(300_000);
  expect(voidedPod, "the flow test runs first").not.toBeNull();
  const diagnostics = attachDiagnostics(page);
  const adminToken = await loginForAccessToken(request, adminCredentials());
  for (const user of [managerUser, warehouseUser, hrManagerUser]) {
    await ensureTestUser(request, adminToken, user);
  }
  await page.setViewportSize({ width: 1366, height: 900 });
  const detailUrl = `/pod/${voidedPod!.id}`;

  // ADMIN and OFFICE: menu, list, composer, Warehouse List and detail.
  for (const credentials of [adminCredentials(), officeUser]) {
    await loginWithCredentials(page, request, credentials);
    await setCookies(page, { locale: "en", theme: "light" });
    await page.goto("/pod");
    await expect(page.getByRole("link", { name: "POD", exact: true })).toBeVisible();
    await expect(page.locator('[data-pod-new="true"]')).toBeVisible();
    await page.goto("/pod/new");
    await expect(page.getByRole("heading", { level: 1, name: "New POD" })).toBeVisible();
    await page.goto("/pod/warehouses");
    await expect(page.locator('[data-pod-forbidden="403"]')).toHaveCount(0);
    await page.goto(detailUrl);
    await expect(page.locator("[data-pod-detail]")).toBeVisible();
  }

  // WAREHOUSE_MANAGER: read + print only.
  await loginWithCredentials(page, request, managerUser);
  await setCookies(page, { locale: "en", theme: "light" });
  await page.goto("/pod");
  await expect(page.getByRole("heading", { level: 1, name: "POD list" })).toBeVisible();
  await expect(page.getByRole("link", { name: "POD", exact: true })).toBeVisible();
  await expect(page.locator('[data-pod-new="true"]')).toHaveCount(0);
  await page.goto("/pod/new");
  await expect(page.locator('[data-pod-forbidden="403"]')).toBeVisible();
  await page.goto(`${detailUrl}/edit`);
  await expect(page.locator('[data-pod-forbidden="403"]')).toBeVisible();
  await page.goto(detailUrl);
  await expect(page.locator("[data-pod-detail]")).toBeVisible();
  await expect(page.locator('[data-pod-void-open="true"]')).toHaveCount(0);
  await expect(page.locator('[data-pod-edit="true"]')).toHaveCount(0);
  await page.goto("/pod/warehouses");
  await expect(page.locator('[data-pod-forbidden="403"]')).toHaveCount(0);

  // WAREHOUSE and HR_MANAGER: no POD permission at all, in both languages.
  for (const [user, locale] of [
    [warehouseUser, "zh-CN"],
    [hrManagerUser, "en"],
  ] as const) {
    await loginWithCredentials(page, request, user);
    await setCookies(page, { locale, theme: "light" });
    for (const url of ["/pod", "/pod/new", detailUrl, `${detailUrl}/edit`, "/pod/warehouses"]) {
      await page.goto(url);
      await expect(page.locator('[data-pod-forbidden="403"]'), url).toBeVisible();
      await expectSingleLanguage(page, locale);
    }
    await expect(page.getByRole("link", { name: "POD", exact: true })).toHaveCount(0);
  }
  await expectNoPageError(page);
  diagnostics.expectClean();
});

test("the first paint is already in the chosen language (no flash, AMZ-POD-07)", async ({ browser, request }) => {
  test.setTimeout(180_000);
  expect(voidedPod, "the flow test runs first").not.toBeNull();
  // Without JavaScript the page is exactly the server render the browser paints first.
  const context = await browser.newContext({ javaScriptEnabled: false, viewport: { width: 1366, height: 900 } });
  const page = await context.newPage();
  await loginWithCredentials(page, request, officeUser);
  for (const locale of ["en", "zh-CN"] as const) {
    await setCookies(page, { locale, theme: "light" });
    for (const url of ["/pod", "/pod/new", `/pod/${voidedPod!.id}`, "/pod/warehouses"]) {
      await page.goto(url);
      await expect(page.locator("main")).toBeVisible();
      await expect(page.locator("html")).toHaveAttribute("lang", locale);
      await expectSingleLanguage(page, locale);
    }
  }
  await context.close();
});

test("POD pages stay usable at 200% browser zoom (AMZ-POD-07)", async ({ browser, request }, testInfo) => {
  test.setTimeout(600_000);
  expect(voidedPod, "the flow test runs first").not.toBeNull();
  // A 1366 x 900 window at 200% zoom: half the CSS pixels, twice the device pixels.
  const context = await browser.newContext({ deviceScaleFactor: 2, viewport: { width: 683, height: 450 } });
  const page = await context.newPage();
  const diagnostics = attachDiagnostics(page);
  await loginWithCredentials(page, request, officeUser);
  const [a, b] = voidedPod!.containers;
  for (const locale of ["en", "zh-CN"] as const) {
    for (const theme of ["light", "dark"] as const) {
      await setCookies(page, { locale, theme });
      const tag = `zoom200-${locale}-${theme}`;
      await page.goto("/pod");
      await expect(page.locator('[data-pod-list-page="true"]')).toBeVisible();
      await expectThemed(page, theme);
      await checkLayout(page, locale, testInfo, `list-${tag}`);
      await page.goto(`/pod/${voidedPod!.id}`);
      await expect(page.locator("[data-pod-detail]")).toBeVisible();
      await checkLayout(page, locale, testInfo, `detail-${tag}`);
      await page.goto("/pod/new");
      await page.locator('select[name="fulfillmentCenterId"]').selectOption({ label: FC_CODE });
      const card = await addContainer(page, a.containerNo);
      await addContainer(page, b.containerNo);
      await card.locator("tr[data-pod-line]").last().getByRole("checkbox").uncheck();
      await expect(card.locator("tr[data-pod-line]").last()).toHaveAttribute("data-pod-line-selected", "false");
      await page.locator('input[name="isaId"]').fill("8800112233");
      await checkLayout(page, locale, testInfo, `composer-${tag}`);
    }
  }
  diagnostics.expectClean();
  await context.close();
});

test("POD pages fit 390, 768, 1366 and 1920 px in light and dark themes", async ({ page, request }, testInfo) => {
  test.setTimeout(900_000);
  expect(voidedPod, "the flow test runs first").not.toBeNull();
  const diagnostics = attachDiagnostics(page);
  await loginWithCredentials(page, request, officeUser);
  const [a, b] = voidedPod!.containers;
  for (const locale of ["en", "zh-CN"] as const) {
    for (const theme of ["light", "dark"] as const) {
      for (const width of [390, 768, 1366, 1920]) {
        await setCookies(page, { locale, theme });
        await page.setViewportSize({ width, height: width === 390 ? 844 : 1000 });
        const tag = `${locale}-${theme}-${width}`;

        await page.goto("/pod");
        await expect(page.locator('[data-pod-list-page="true"]')).toBeVisible();
        await expectThemed(page, theme);
        await checkLayout(page, locale, testInfo, `list-${tag}`);

        await page.goto(`/pod/${voidedPod!.id}`);
        await expect(page.locator("[data-pod-detail]")).toBeVisible();
        await checkLayout(page, locale, testInfo, `detail-${tag}`);

        await page.goto("/pod/new");
        await page.locator('select[name="fulfillmentCenterId"]').selectOption({ label: FC_CODE });
        const card = await addContainer(page, a.containerNo);
        await addContainer(page, b.containerNo);
        // The long line table scrolls inside its own box and stays operable.
        const scroller = card.locator('[data-pod-lines-scroll="true"]');
        await scroller.evaluate((element) => {
          element.scrollLeft = element.scrollWidth;
        });
        await card.locator("tr[data-pod-line]").last().getByRole("checkbox").uncheck();
        await expect(card.locator("tr[data-pod-line]").last()).toHaveAttribute("data-pod-line-selected", "false");
        await checkLayout(page, locale, testInfo, `composer-${tag}`);
      }
    }
  }
  diagnostics.expectClean();
});

// ------------------------------------------------------------------ helpers

const COPY = {
  en: {
    addContainer: "Add container",
    alreadyOnPod: "Already on POD",
    listTitle: "POD list",
    newTitle: "New POD",
    restoreDefault: "Restore default",
  },
  "zh-CN": {
    addContainer: "加入柜子",
    alreadyOnPod: "已在 POD 中",
    listTitle: "POD 列表",
    newTitle: "新建 POD",
    restoreDefault: "恢复默认",
  },
} as const;

// Copy of the other locale that must never appear (one language at a time).
const FOREIGN_COPY: Record<"en" | "zh-CN", RegExp[]> = {
  en: [/[一-鿿]/u],
  "zh-CN": [
    /POD list/,
    /New POD/,
    /Add container/,
    /Revision history/,
    /Print requests/,
    /Audit trail/,
    /Total pallets/,
    /Fulfillment Center/,
    /Restore default/,
    /Download PDF/,
    /Generated/,
  ],
};

async function addContainer(page: Page, containerNo: string) {
  await page.locator('input[name="containerNo"]').fill(containerNo);
  const response = page.waitForResponse(
    (item) => item.url().includes("/api/pod-documents/candidates") && item.request().method() === "GET",
  );
  await page.locator('form:has(input[name="containerNo"]) button[type="submit"]').click();
  expect((await response).status()).toBe(200);
  const card = page.locator(`[data-pod-container="${containerNo}"]`);
  await expect(card).toBeVisible();
  return card;
}

async function expectGenerated(page: Page, revisionNo: number) {
  await expect(
    page.locator(`[data-pod-current-revision="${revisionNo}"] [data-pod-generation="GENERATED"]`).first(),
  ).toBeVisible({ timeout: 180_000 });
  await expect(page.locator(`[data-pod-print="${revisionNo}"]`)).toBeEnabled();
}

async function printRevision(page: Page, selector: string, revisionNo: number) {
  const response = page.waitForResponse(
    (item) =>
      item.url().endsWith(`/revisions/${revisionNo}/print`) && item.request().method() === "POST",
  );
  // Headless Chromium has no built-in PDF viewer: the page then hands the PDF over
  // as a download instead of a print frame. Headed browsers get the print frame.
  const inlineViewer = await page.evaluate(() => navigator.pdfViewerEnabled !== false);
  const download = inlineViewer ? null : page.waitForEvent("download");
  await page.locator(selector).click();
  const printed = await response;
  expect(printed.status()).toBe(201);
  expect(printed.headers()["content-type"]).toContain("application/pdf");
  if (inlineViewer) {
    await expect(page.locator('[data-pod-notice="printed"]')).toBeVisible();
    await expect(page.locator('[data-pod-print-frame="true"]')).toHaveCount(1);
  } else {
    const file = await download!;
    expect(file.suggestedFilename()).toMatch(new RegExp(`-r${revisionNo}\\.pdf$`));
    await expect(page.locator('[data-pod-notice="printDownloaded"]')).toBeVisible();
  }
}

async function expectDownload(page: Page, selector: string, name: RegExp) {
  const download = page.waitForEvent("download");
  await page.locator(selector).click();
  const file = await download;
  expect(file.suggestedFilename()).toMatch(name);
  expect(await file.failure()).toBeNull();
}

async function expectSingleLanguage(page: Page, locale: "en" | "zh-CN") {
  const text = await page.locator("main").innerText();
  for (const pattern of FOREIGN_COPY[locale]) {
    expect(text, `visible ${locale} text should not match ${pattern}`).not.toMatch(pattern);
  }
}

async function expectNoHorizontalPageOverflow(page: Page) {
  const overflow = await page.evaluate(
    () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
  );
  expect(overflow).toBeLessThanOrEqual(1);
}

async function expectThemed(page: Page, theme: "dark" | "light") {
  await expect(page.locator("html")).toHaveAttribute("data-theme", theme);
}

async function checkLayout(page: Page, locale: "en" | "zh-CN", testInfo: TestInfo, name: string) {
  await expectNoHorizontalPageOverflow(page);
  await expectSingleLanguage(page, locale);
  // No two buttons or links in the main area overlap each other.
  const overlaps = await page.evaluate(() => {
    const boxes = [...document.querySelectorAll("main a, main button")]
      .map((element) => element.getBoundingClientRect())
      .filter((box) => box.width > 0 && box.height > 0);
    let count = 0;
    for (let i = 0; i < boxes.length; i += 1) {
      for (let j = i + 1; j < boxes.length; j += 1) {
        const a = boxes[i]!;
        const b = boxes[j]!;
        if (a.left + 0.5 < b.right && b.left + 0.5 < a.right && a.top + 0.5 < b.bottom && b.top + 0.5 < a.bottom) {
          count += 1;
        }
      }
    }
    return count;
  });
  expect(overlaps, `${name}: overlapping controls`).toBe(0);
  await page.screenshot({ fullPage: true, path: testInfo.outputPath(`amz-pod-06-${name}.png`) });
}

function attachDiagnostics(page: Page) {
  const problems: string[] = [];
  page.on("console", (message) => {
    if (
      message.type() === "error" ||
      /hydration|did not match|missing translation|server rendered html/i.test(message.text())
    ) {
      problems.push(`console: ${message.text()}`);
    }
  });
  page.on("pageerror", (error) => problems.push(`pageerror: ${error.message}`));
  page.on("requestfailed", (request) => {
    const failure = request.failure()?.errorText ?? "failed";
    // Navigating away aborts in-flight RSC prefetches; that is not a failed request.
    if (/ERR_ABORTED/.test(failure) && /_rsc=|\/_next\//.test(request.url())) return;
    problems.push(`requestfailed: ${request.method()} ${new URL(request.url()).pathname} ${failure}`);
  });
  page.on("response", (response) => {
    if (response.status() >= 500) {
      problems.push(`http ${response.status()}: ${new URL(response.url()).pathname}`);
    }
  });
  return {
    expectClean() {
      expect(problems).toEqual([]);
    },
  };
}

async function setCookies(
  page: Page,
  { locale, theme }: { locale: "en" | "zh-CN"; theme: "dark" | "light" },
) {
  await page.context().addCookies([
    { httpOnly: false, name: "bestar_locale", sameSite: "Lax", secure: false, url: E2E_BASE_URL, value: locale },
    { httpOnly: false, name: "bestar_theme", sameSite: "Lax", secure: false, url: E2E_BASE_URL, value: theme },
  ]);
}

function adminCredentials() {
  return {
    email: process.env.E2E_ADMIN_EMAIL ?? "",
    password: process.env.E2E_ADMIN_PASSWORD ?? "",
  };
}

let cachedOfficeToken: string | null = null;
async function officeToken(request: APIRequestContext): Promise<string> {
  cachedOfficeToken ??= await loginForAccessToken(request, officeUser);
  return cachedOfficeToken;
}

async function apiJson<T>(request: APIRequestContext, url: string, token: string): Promise<T> {
  const response = await request.get(url, { headers: authHeaders(token) });
  expect(response.status(), url).toBe(200);
  return (await response.json()) as T;
}

/**
 * Two real plans with fresh container numbers, parsed and given Unloading
 * Completion (a COMPLETED pay container, the source the API checks).
 */
async function prepareContainers(request: APIRequestContext, testInfo: TestInfo): Promise<RunContainer[]> {
  const adminToken = await loginForAccessToken(request, adminCredentials());
  await ensureTestUser(request, adminToken, officeUser);
  cachedOfficeToken = null;
  await ensureFulfillmentCenter(request, adminToken);
  const result: RunContainer[] = [];
  for (const sample of SAMPLES) {
    const containerNo = uniquePolicyContainerNo();
    const workbook = await createDerivedSampleWorkbook(testInfo, sample.file, sample.containerNo, containerNo);
    const upload = await request.post("/api/imports", {
      headers: authHeaders(adminToken),
      multipart: {
        file: {
          buffer: readFileSync(workbook),
          mimeType: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
          name: path.basename(workbook),
        },
      },
    });
    expect(upload.status()).toBe(201);
    const importId = ((await upload.json()) as { id: string }).id;
    importIds.push(importId);
    const parse = await request.post(`/api/imports/${importId}/parse`, { headers: authHeaders(adminToken) });
    expect(parse.status()).toBe(201);
    const parsed = (await parse.json()) as { containers: Array<{ id: string; containerNo: string }> };
    expect(parsed.containers).toHaveLength(1);
    const container = parsed.containers[0]!;
    expect(container.containerNo).toBe(containerNo);
    containerIds.push(container.id);
    const payContainerId = `e2epod06${container.id}`.slice(0, 40);
    payContainerIds.push(payContainerId);
    runSql(
      `
BEGIN;
INSERT INTO pay_containers (id, pay_container_no, classification, status, rate_amount, completed_at, updated_at)
VALUES (:'pay_id', :'pay_no', 'OCEAN_CONTAINER', 'COMPLETED', 0, now(), now());
INSERT INTO pay_container_containers (id, pay_container_id, container_id, container_no, updated_at)
VALUES (:'link_id', :'pay_id', :'container_id', :'container_no', now());
COMMIT;
`,
      [
        "-v", `pay_id=${payContainerId}`,
        "-v", `pay_no=E2E-AMZPOD06-${containerNo}`,
        "-v", `link_id=${payContainerId}l`,
        "-v", `container_id=${container.id}`,
        "-v", `container_no=${containerNo}`,
      ],
    );
    result.push({ id: container.id, containerNo });
  }
  return result;
}

async function ensureFulfillmentCenter(request: APIRequestContext, adminToken: string) {
  const existing = runSql(
    `SELECT id || '|' || CASE WHEN active THEN 'active' ELSE 'inactive' END FROM fulfillment_centers WHERE code = :'code';`,
    ["-v", `code=${FC_CODE}`],
  ).trim();
  if (existing) {
    expect(existing.endsWith("|active"), "the local Fulfillment Center for the plans must be active").toBe(true);
    return;
  }
  const created = await request.post("/api/fulfillment-centers", {
    data: { code: FC_CODE, address: "1 Synthetic Test Way, Testville, AB", postalCode: "T0T 0T0" },
    headers: authHeaders(adminToken),
  });
  expect(created.status()).toBe(201);
  createdFcId = ((await created.json()) as { id: string }).id;
}

async function cleanup(request: APIRequestContext) {
  const ids = containerIds.filter((id) => /^[a-z0-9]+$/.test(id));
  if (ids.length) {
    const podIds = runSql(
      `SELECT DISTINCT r.pod_document_id FROM pod_revisions r
         JOIN pod_revision_containers c ON c.revision_id = r.id
        WHERE c.container_id = ANY(string_to_array(:'ids', ','));`,
      ["-v", `ids=${ids.join(",")}`],
    )
      .trim()
      .split("\n")
      .filter((id) => /^[a-z0-9]+$/.test(id));
    if (podIds.length) {
      runSql(
        `
BEGIN;
CREATE TEMP TABLE run_revisions AS
  SELECT id, pdf_file_id, xlsx_file_id FROM pod_revisions WHERE pod_document_id = ANY(string_to_array(:'pods', ','));
DELETE FROM pod_print_events WHERE pod_document_id = ANY(string_to_array(:'pods', ','));
DELETE FROM pod_audit_events WHERE pod_document_id = ANY(string_to_array(:'pods', ','));
UPDATE pod_documents SET current_revision_id = NULL WHERE id = ANY(string_to_array(:'pods', ','));
DELETE FROM pod_revision_lines WHERE revision_id IN (SELECT id FROM run_revisions);
DELETE FROM pod_revision_containers WHERE revision_id IN (SELECT id FROM run_revisions);
DELETE FROM pod_revisions WHERE id IN (SELECT id FROM run_revisions);
DELETE FROM async_jobs WHERE target_id IN (SELECT id FROM run_revisions);
DELETE FROM generated_files WHERE id IN (SELECT pdf_file_id FROM run_revisions UNION SELECT xlsx_file_id FROM run_revisions)
   OR storage_path LIKE ANY (SELECT '%/pod-documents/' || p || '/%' FROM unnest(string_to_array(:'pods', ',')) AS p);
DELETE FROM pod_documents WHERE id = ANY(string_to_array(:'pods', ','));
COMMIT;
`,
        ["-v", `pods=${podIds.join(",")}`],
      );
      for (const podId of podIds) {
        const directory = `/workspace/storage/pod-documents/${podId}`;
        if (existsSync(directory)) rmSync(directory, { recursive: true, force: true });
      }
    }
    runSql(
      `
BEGIN;
DELETE FROM pay_container_containers WHERE pay_container_id = ANY(string_to_array(:'pays', ','));
DELETE FROM pay_containers WHERE id = ANY(string_to_array(:'pays', ','));
COMMIT;
`,
      ["-v", `pays=${payContainerIds.join(",")}`],
    );
  }
  if (importIds.length) {
    const adminToken = await loginForAccessToken(request, adminCredentials());
    for (const importId of importIds) {
      const response = await request.delete(`/api/imports/${importId}`, {
        data: { reason: "AMZ_POD_06_E2E_CLEANUP" },
        headers: authHeaders(adminToken),
      });
      expect(response.status(), "import cleanup").toBe(200);
    }
    purgeDeletedImports(importIds);
  }
  if (createdFcId) {
    runSql(
      `
BEGIN;
DELETE FROM fulfillment_center_audit_events WHERE fulfillment_center_id = :'fc';
DELETE FROM fulfillment_centers WHERE id = :'fc';
COMMIT;
`,
      ["-v", `fc=${createdFcId}`],
    );
  }
}

function runSql(sql: string, variables: string[]): string {
  const result = spawnSync(
    "psql",
    [
      "-h", requiredEnv("POSTGRES_HOST"),
      "-U", requiredEnv("POSTGRES_USER"),
      "-d", requiredEnv("POSTGRES_DB"),
      "-At",
      "-v", "ON_ERROR_STOP=1",
      ...variables,
    ],
    {
      encoding: "utf8",
      env: { ...process.env, PGPASSWORD: requiredEnv("POSTGRES_PASSWORD") },
      input: sql,
    },
  );
  expect(result.status, result.stderr).toBe(0);
  return result.stdout;
}

function requiredEnv(name: string): string {
  const value = process.env[name];
  expect(value, `${name} is required for the POD E2E fixture`).toBeTruthy();
  return value!;
}
