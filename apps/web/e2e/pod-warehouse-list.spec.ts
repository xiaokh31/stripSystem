import { spawnSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import { unlinkSync } from "node:fs";
import { expect, test, type Page } from "@playwright/test";
import { warehouseListWorkbook } from "./fixtures/warehouse-list-workbook";
import {
  E2E_BASE_URL,
  ensureTestUser,
  expectNoPageError,
  loginForAccessToken,
  loginWithCredentials,
} from "./helpers";

/**
 * AMZ-POD-04 Warehouse List page. Every Fulfillment Center code is SYNTHETIC
 * and starts with a per-run prefix; cleanup deletes exactly those rows, their
 * audit events, this run's import batches and their stored files.
 */

const prefix = `W${randomBytes(8)
  .toString("hex")
  .toUpperCase()
  .replace(/[^A-Z0-9]/g, "")
  .slice(0, 6)}`;
const code = (suffix: string) => `${prefix}${suffix}`;
const importIds = new Set<string>();

const officeUser = {
  email: "e2e-pod-warehouse-office@bestarcca.com",
  name: "E2E POD Warehouse Office",
  password: "Bestar-E2E-Pod-Warehouse-Office-123!",
  roleCodes: ["OFFICE"],
};
const managerUser = {
  email: "e2e-pod-warehouse-manager@bestarcca.com",
  name: "E2E POD Warehouse Manager",
  password: "Bestar-E2E-Pod-Warehouse-Manager-123!",
  roleCodes: ["WAREHOUSE_MANAGER"],
};

test.describe.configure({ mode: "serial" });

test.afterAll(() => {
  cleanupWarehouseListFixture();
});

test("office manages the Warehouse List and imports a synthetic workbook at 1366 px", async ({
  page,
  request,
}) => {
  await page.setViewportSize({ width: 1366, height: 900 });
  const adminToken = await loginForAccessToken(request, adminCredentials());
  await ensureTestUser(request, adminToken, officeUser);
  await loginWithCredentials(page, request, officeUser);
  await setLocale(page, "en");

  // AMZ-POD-06: the POD menu opens the POD list; the Warehouse List is its sub-item.
  await page.goto("/pod");
  await page.locator('[data-pod-subnav="true"]').getByRole("link", { name: "Warehouse List" }).click();
  await expect(page).toHaveURL(/\/pod\/warehouses$/);
  await expect(
    page.getByRole("link", { name: "POD", exact: true }).filter({ visible: true }).first(),
  ).toBeVisible();
  await expect(page.getByRole("heading", { level: 1, name: "Warehouse List" })).toBeVisible();

  // Create with an invalid postal code, then fix it.
  await page.getByRole("button", { name: "Add Fulfillment Center" }).click();
  const editor = page.locator('[data-fc-editor="create"]');
  await editor.getByLabel("Code", { exact: true }).fill(code("A").toLowerCase());
  await editor.getByLabel("Address", { exact: true }).fill("1 Synthetic Way, Testville, AB");
  await editor.getByLabel("Postal code", { exact: true }).fill("T0T 0TW");
  await editor.getByRole("button", { name: "Save" }).click();
  await expect(editor.locator('[data-fc-editor-error="FC_POSTAL_CODE_INVALID"]')).toBeVisible();
  await editor.getByLabel("Postal code", { exact: true }).fill("t0t0t0");
  await editor.getByRole("button", { name: "Save" }).click();
  await expect(page.locator('[data-fc-notice="success"]')).toContainText(`${code("A")} saved.`);
  const row = page.locator(`[data-fc-row="${code("A")}"]`);
  await expect(row).toContainText(`${code("A")}, 1 Synthetic Way, Testville, AB T0T 0T0`);
  await expect(row).toContainText("T0T 0T0");

  // Duplicate code is rejected with a stable message.
  await page.getByRole("button", { name: "Add Fulfillment Center" }).click();
  await editor.getByLabel("Code", { exact: true }).fill(code("A"));
  await editor.getByLabel("Address", { exact: true }).fill("Other");
  await editor.getByLabel("Postal code", { exact: true }).fill("T0T 0T0");
  await editor.getByRole("button", { name: "Save" }).click();
  await expect(editor.locator('[data-fc-editor-error="FC_CODE_DUPLICATE"]')).toBeVisible();
  await editor.getByRole("button", { name: "Cancel" }).click();

  // Deactivate with confirmation, filter, reactivate.
  await row.getByRole("button", { name: "Deactivate" }).click();
  await expect(row.locator('[data-fc-confirm="deactivate"]')).toBeVisible();
  await row.getByRole("button", { name: "Deactivate" }).click();
  await expect(row).toHaveAttribute("data-fc-active", "false");
  await page.getByLabel("Search code or address").fill(prefix);
  await page.locator('select[name="status"]').selectOption("active");
  await page.getByRole("button", { name: "Search", exact: true }).click();
  await expect(row).toHaveCount(0);
  await page.locator('select[name="status"]').selectOption("inactive");
  await page.getByRole("button", { name: "Search", exact: true }).click();
  await expect(row).toBeVisible();
  await row.getByRole("button", { name: "Activate" }).click();
  await expect(page.locator('[data-fc-notice="success"]')).toContainText(`${code("A")} activated.`);
  await page.locator('select[name="status"]').selectOption("all");

  // Import: preview, then confirm.
  await page.getByRole("button", { name: "Import Warehouse List" }).click();
  const importPanel = page.locator('[data-fc-import="true"]');
  await importPanel.getByLabel("Workbook (.xlsx)").setInputFiles({
    buffer: warehouseListWorkbook([
      [code("N"), "20 Synthetic Way, Testville, AB T4T 4T4"],
      [code("A"), "1 Synthetic Way, Testville, AB T0T 0T0"],
      [code("P"), "22 Synthetic Way, Testville, AB"],
    ]),
    mimeType: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
    name: "warehouse-list.xlsx",
  });
  const previewResponse = page.waitForResponse(
    (response) =>
      response.url().endsWith("/api/fulfillment-centers/imports") &&
      response.request().method() === "POST",
  );
  await importPanel.getByRole("button", { name: "Preview import" }).click();
  const preview = await (await previewResponse).json();
  importIds.add(preview.id);
  await expect(importPanel.locator("[data-fc-import-summary]")).toHaveText(
    "3 rows: 1 new, 0 unchanged, 1 conflicts, 1 invalid.",
  );
  expect(preview.counts.rowCount).toBe(3);
  // The existing entry has a different address text: shown, never overwritten.
  await expect(
    importPanel.locator(`[data-fc-import-row="${code("A")}"]`),
  ).toHaveAttribute("data-fc-import-row-status", "CONFLICT");
  await expect(
    importPanel.locator(`[data-fc-import-row="${code("P")}"]`),
  ).toHaveAttribute("data-fc-import-row-status", "INVALID");
  await importPanel.getByRole("button", { name: "Confirm and add 1 new entries" }).click();
  await expect(importPanel.locator("[data-fc-import-result]")).toContainText(
    "Import confirmed: 1 Fulfillment Centers added.",
  );
  await expect(page.locator(`[data-fc-row="${code("N")}"]`)).toContainText("Imported");

  // Delete with confirmation.
  const imported = page.locator(`[data-fc-row="${code("N")}"]`);
  await imported.getByRole("button", { name: "Delete" }).click();
  await imported.locator('[data-fc-confirm="delete"]').getByRole("button", { name: "Delete" }).click();
  await expect(page.locator('[data-fc-notice="success"]')).toContainText(`${code("N")} deleted.`);
  await expect(imported).toHaveCount(0);
  await expectNoPageError(page);
});

test("Warehouse List works at 390 px and switches to one language at a time", async ({
  page,
  request,
}) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await loginWithCredentials(page, request, officeUser);
  await setLocale(page, "zh-CN");
  await page.goto("/pod/warehouses");
  await expect(page.getByRole("heading", { level: 1, name: "亚马逊仓库列表" })).toBeVisible();
  await expect(page.getByRole("button", { name: "新增亚马逊仓库" })).toBeVisible();
  await expectNoForbiddenText(page, [/Warehouse List/, /Add Fulfillment Center/, /Search code or address/]);
  await expectNoHorizontalPageOverflow(page);

  await page.getByRole("button", { name: "新增亚马逊仓库" }).click();
  const editor = page.locator('[data-fc-editor="create"]');
  await editor.getByLabel("代码", { exact: true }).fill(code("Z"));
  await editor.getByLabel("地址", { exact: true }).fill("9 Synthetic Way, Testville, AB T9T 9T9");
  await editor.getByLabel("邮编", { exact: true }).fill("T9T 9T9");
  await editor.getByRole("button", { name: "保存" }).click();
  await expect(page.locator('[data-fc-notice="success"]')).toContainText(`${code("Z")} 已保存。`);
  await expectNoHorizontalPageOverflow(page);

  await setLocale(page, "en");
  await page.reload();
  await expect(page.getByRole("heading", { level: 1, name: "Warehouse List" })).toBeVisible();
  await expectNoForbiddenText(page, [/亚马逊仓库列表/, /新增亚马逊仓库/]);
  await expectNoHorizontalPageOverflow(page);
  await expectNoPageError(page);
});

test("WAREHOUSE_MANAGER reads the Warehouse List without manage controls", async ({
  page,
  request,
}) => {
  await page.setViewportSize({ width: 1366, height: 900 });
  const adminToken = await loginForAccessToken(request, adminCredentials());
  await ensureTestUser(request, adminToken, managerUser);
  await loginWithCredentials(page, request, managerUser);
  await setLocale(page, "en");
  await page.goto("/pod/warehouses");
  await expect(page.getByRole("heading", { level: 1, name: "Warehouse List" })).toBeVisible();
  await expect(page.getByText("You can view the Warehouse List.", { exact: false })).toBeVisible();
  await expect(page.getByRole("button", { name: "Add Fulfillment Center" })).toHaveCount(0);
  await expect(page.getByRole("button", { name: "Import Warehouse List" })).toHaveCount(0);
  await page.getByLabel("Search code or address").fill(prefix);
  await page.getByRole("button", { name: "Search", exact: true }).click();
  await expect(page.locator(`[data-fc-row="${code("A")}"]`)).toBeVisible();
  await expect(page.locator(`[data-fc-row="${code("A")}"]`).getByRole("button")).toHaveCount(0);
  await expectNoPageError(page);
});

function adminCredentials() {
  return {
    email: process.env.E2E_ADMIN_EMAIL ?? "",
    password: process.env.E2E_ADMIN_PASSWORD ?? "",
  };
}

async function setLocale(page: Page, locale: "en" | "zh-CN"): Promise<void> {
  await page.context().addCookies([
    {
      httpOnly: false,
      name: "bestar_locale",
      sameSite: "Lax",
      secure: false,
      url: E2E_BASE_URL,
      value: locale,
    },
  ]);
}

async function expectNoForbiddenText(page: Page, patterns: RegExp[]): Promise<void> {
  const text = await page.locator("main").innerText();
  for (const pattern of patterns) {
    expect(text, `visible text should not match ${pattern}`).not.toMatch(pattern);
  }
}

async function expectNoHorizontalPageOverflow(page: Page): Promise<void> {
  const overflow = await page.evaluate(
    () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
  );
  expect(overflow).toBeLessThanOrEqual(1);
}

function cleanupWarehouseListFixture(): void {
  const ids = [...importIds].filter((id) => /^[a-z0-9]+$/.test(id));
  const storedPaths = runSql(
    `SELECT stored_path FROM fulfillment_center_imports WHERE id = ANY(string_to_array(:'ids', ','));`,
    ["-v", `ids=${ids.join(",")}`],
  )
    .trim()
    .split("\n")
    .filter(Boolean);
  runSql(
    `
BEGIN;
DELETE FROM fulfillment_center_audit_events
 WHERE code_snapshot LIKE :'pattern'
    OR import_id = ANY(string_to_array(:'ids', ','))
    OR fulfillment_center_id IN (SELECT id FROM fulfillment_centers WHERE code LIKE :'pattern');
DELETE FROM fulfillment_centers WHERE code LIKE :'pattern';
DELETE FROM fulfillment_center_imports WHERE id = ANY(string_to_array(:'ids', ','));
COMMIT;
`,
    ["-v", `pattern=${prefix}%`, "-v", `ids=${ids.join(",")}`],
  );
  for (const storedPath of storedPaths) {
    const local = storedPath.replace(/^.*\/storage\//, "/workspace/storage/");
    expect(
      /^\/workspace\/storage\/fulfillment-center-imports\/[0-9a-f]{64}\.xlsx$/.test(local),
      "unsafe Warehouse List fixture path",
    ).toBe(true);
    try {
      unlinkSync(local);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
    }
  }
}

function runSql(sql: string, variables: string[]): string {
  const result = spawnSync(
    "psql",
    [
      "-h",
      requiredEnv("POSTGRES_HOST"),
      "-U",
      requiredEnv("POSTGRES_USER"),
      "-d",
      requiredEnv("POSTGRES_DB"),
      "-At",
      "-v",
      "ON_ERROR_STOP=1",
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
  expect(value, `${name} is required for Warehouse List fixture cleanup`).toBeTruthy();
  return value!;
}
