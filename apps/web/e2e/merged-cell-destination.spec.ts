import { readFile } from "node:fs/promises";
import path from "node:path";
import { expect, test, type APIRequestContext, type Page } from "@playwright/test";
import { purgeDeletedImports, runSql } from "./fixtures/db-fixture";
import {
  authHeaders,
  E2E_ADMIN_EMAIL,
  E2E_ADMIN_PASSWORD,
  E2E_BASE_URL,
  loginForAccessToken,
  loginThroughApi,
} from "./helpers";
import { uniquePolicyContainerNo } from "./real-workbook-fixture";

/**
 * FILE-UPLOAD-04 on the full Docker stack. The real sample's destination,
 * waybill, weight and volume cells are merged over several FBA rows. A byte
 * copy is uploaded under this run's container number (the sample names its
 * container only in the file name) with a ZIP archive comment, so the run owns
 * its SHA-256 and no cell changes. Rows 24-26 share one merged weight and one
 * merged volume. Assertions use row numbers and localized copy only; no FC
 * code, FBA, Ref#, waybill or address is printed.
 */
const repoRoot = path.resolve(process.cwd(), "../..");
const samplePath = path.join(
  repoRoot,
  "samples",
  "unloading-plans",
  "UETU7421343 UNLOADING PLAN.xlsx",
);

const COPY = {
  en: {
    sharedVolume: "Volume is merged with row 24 (rows 24–26 share one value).",
    sharedWeight: "Weight is merged with row 24 (rows 24–26 share one value).",
    totalWeight: "Weight is the total of rows 24–26.",
    weightMissing: "Weight missing",
    missingDestination: "Destination code is missing.",
    containerWarnings: "Container warnings",
  },
  "zh-CN": {
    sharedVolume: "体积与第 24 行合并（第 24–26 行共用一个值）。",
    sharedWeight: "重量与第 24 行合并（第 24–26 行共用一个值）。",
    totalWeight: "重量是第 24–26 行的合计。",
    weightMissing: "缺少重量",
    missingDestination: "目的仓代码缺失。",
    containerWarnings: "柜子警告",
  },
} as const;

interface RunState {
  importIds: string[];
  payContainerIds: string[];
  createdFcId: string | null;
}

// Cleanup runs in afterEach so it still runs, with its own time, after a timeout.
let state: RunState = { importIds: [], payContainerIds: [], createdFcId: null };

test.afterEach(async ({ request }) => {
  const run = state;
  state = { importIds: [], payContainerIds: [], createdFcId: null };
  await cleanup(request, run);
});

for (const locale of ["en", "zh-CN"] as const) {
  test(`merged destinations, weight and volume read as merged in ${locale}`, async ({
    page,
    request,
  }) => {
    test.setTimeout(240_000);
    await page.setViewportSize({ width: 1366, height: 900 });
    const copy = COPY[locale];
    const other = COPY[locale === "en" ? "zh-CN" : "en"];
    const problems = attachDiagnostics(page);
    const token = await loginThroughApi(page, request);
    await page.context().addCookies([
      {
        name: "bestar_locale",
        sameSite: "Lax",
        url: new URL(E2E_BASE_URL).origin,
        value: locale,
      },
    ]);

    const containerNo = uniquePolicyContainerNo();
    const { importId, containerId } = await importSampleCopy(
      request,
      token,
      containerNo,
      state,
    );

    // Import detail: the merged volume rows are named; nothing is "missing".
    await page.goto(`/imports/${importId}`, { waitUntil: "networkidle" });
    await expect(page.locator("html")).toHaveAttribute("lang", locale);
    await expect(page.getByText(copy.sharedVolume, { exact: true })).toHaveCount(2);
    await expect(page.getByText(other.sharedVolume, { exact: true })).toHaveCount(0);
    await expect(page.getByText(copy.missingDestination)).toHaveCount(0);
    await expect(page.locator("main")).not.toContainText("MERGED_CELL");
    await expect(page.locator("main")).not.toContainText("volumeCbm");

    // Container detail: the same container-level warning, one language.
    await page.goto(`/containers/${containerId}`, { waitUntil: "networkidle" });
    const warnings = page.locator("section", {
      has: page.getByRole("heading", { name: copy.containerWarnings }),
    });
    await expect(warnings).toContainText(copy.sharedVolume);
    await expect(warnings).not.toContainText(other.sharedVolume);
    await expect(warnings).not.toContainText(copy.missingDestination);

    // POD composer: covered rows say "merged with row 24", not "weight missing".
    const fcCode = anchorDestination(containerId);
    await ensureFulfillmentCenter(request, token, fcCode, state);
    completeUnloading(containerId, containerNo, state);
    await page.goto("/pod/new", { waitUntil: "networkidle" });
    await page.locator('input[name="fcSearch"]').fill(fcCode.toLowerCase());
    await page
      .locator('select[name="fulfillmentCenterId"]')
      .selectOption({ label: fcCode });
    const card = await addContainer(page, containerNo);
    const row = (lineNo: number) => card.locator(`tr[data-pod-line="${lineNo}"]`);
    for (const lineNo of [25, 26]) {
      const covered = row(lineNo);
      await expect(
        covered.locator('[data-pod-warning="MERGED_CELL_VALUE_SHARED"]'),
      ).toHaveText(copy.sharedWeight);
      await expect(covered.locator('[data-pod-warning="WEIGHT_MISSING"]')).toHaveCount(0);
      await expect(covered).not.toContainText(copy.weightMissing);
      await expect(covered).not.toContainText(other.sharedWeight);
    }
    await expect(
      row(24).locator('[data-pod-warning="MERGED_CELL_VALUE_TOTAL"]'),
    ).toHaveText(copy.totalWeight);

    // A weight entered by hand clears the hint on that row only.
    await row(25).locator('[data-pod-field="weightKg"] input').fill("100");
    await expect(row(25).locator("[data-pod-warning^=MERGED_CELL]")).toHaveCount(0);
    await expect(row(25).locator('[data-pod-warning="WEIGHT_MISSING"]')).toHaveCount(0);
    await expect(
      row(26).locator('[data-pod-warning="MERGED_CELL_VALUE_SHARED"]'),
    ).toHaveText(copy.sharedWeight);
    await row(24).locator('[data-pod-field="weightKg"] input').fill("500");
    await expect(row(24).locator("[data-pod-warning^=MERGED_CELL]")).toHaveCount(0);
    await expect(page.locator("main")).not.toContainText("MERGED_CELL");
    problems.expectClean();
  });
}

async function importSampleCopy(
  request: APIRequestContext,
  token: string,
  containerNo: string,
  run: RunState,
): Promise<{ importId: string; containerId: string }> {
  const bytes = withArchiveComment(await readFile(samplePath), `fu04 ${containerNo}`);
  const uploaded = await request.post("/api/imports", {
    headers: authHeaders(token),
    multipart: {
      file: {
        buffer: bytes,
        mimeType: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
        name: `${containerNo} UNLOADING PLAN.xlsx`,
      },
    },
  });
  expect(uploaded.status()).toBe(201);
  const importId = ((await uploaded.json()) as { id: string }).id;
  run.importIds.push(importId);
  const parsed = await request.post(`/api/imports/${importId}/parse`, {
    headers: authHeaders(token),
  });
  expect(parsed.status()).toBe(201);
  const containers = ((await parsed.json()) as {
    containers: Array<{ id: string; containerNo: string }>;
  }).containers;
  expect(containers.map((item) => item.containerNo)).toEqual([containerNo]);
  return { importId, containerId: containers[0]!.id };
}

/** Same workbook bytes with a ZIP archive comment: a new SHA-256, no cell changed. */
function withArchiveComment(bytes: Buffer, comment: string): Buffer {
  const eocd = bytes.lastIndexOf(Buffer.from([0x50, 0x4b, 0x05, 0x06]));
  expect(eocd, "zip end-of-central-directory").toBeGreaterThan(0);
  expect(eocd + 22 + bytes.readUInt16LE(eocd + 20)).toBe(bytes.length);
  const head = Buffer.from(bytes.subarray(0, eocd + 22));
  const text = Buffer.from(comment, "ascii");
  head.writeUInt16LE(text.length, eocd + 20);
  return Buffer.concat([head, text]);
}

/** The destination of the merged weight's anchor row, read from this run's rows. */
function anchorDestination(containerId: string): string {
  const code = runSql(
    `SELECT destination_code FROM container_lines
      WHERE container_id = :'container_id' AND line_no = 24;`,
    { container_id: containerId },
  ).trim();
  expect(code, "anchor row destination").toMatch(/^(?:CA-)?[A-Z]{3}[0-9]$/);
  return code;
}

async function ensureFulfillmentCenter(
  request: APIRequestContext,
  token: string,
  code: string,
  run: RunState,
): Promise<void> {
  const existing = runSql(
    `SELECT CASE WHEN active THEN 'active' ELSE 'inactive' END
       FROM fulfillment_centers WHERE code = :'code';`,
    { code },
  ).trim();
  if (existing) {
    expect(existing, "the local Fulfillment Center must be active").toBe("active");
    return;
  }
  const created = await request.post("/api/fulfillment-centers", {
    data: { address: "1 Synthetic Test Way, Testville, AB", code, postalCode: "T0T 0T0" },
    headers: authHeaders(token),
  });
  expect(created.status()).toBe(201);
  run.createdFcId = ((await created.json()) as { id: string }).id;
}

/** Unloading Completion through a COMPLETED pay container, the source the POD API checks. */
function completeUnloading(containerId: string, containerNo: string, run: RunState): void {
  const payContainerId = `e2efu04${containerId}`.slice(0, 40);
  run.payContainerIds.push(payContainerId);
  runSql(
    `BEGIN;
INSERT INTO pay_containers (id, pay_container_no, classification, status, rate_amount, completed_at, updated_at)
VALUES (:'pay_id', :'pay_no', 'OCEAN_CONTAINER', 'COMPLETED', 0, now(), now());
INSERT INTO pay_container_containers (id, pay_container_id, container_id, container_no, updated_at)
VALUES (:'link_id', :'pay_id', :'container_id', :'container_no', now());
COMMIT;`,
    {
      container_id: containerId,
      container_no: containerNo,
      link_id: `${payContainerId}l`,
      pay_id: payContainerId,
      pay_no: `E2E-FU04-${containerNo}`,
    },
  );
}

async function addContainer(page: Page, containerNo: string) {
  await page.locator('input[name="containerNo"]').fill(containerNo);
  const response = page.waitForResponse(
    (item) =>
      item.url().includes("/api/pod-documents/candidates") &&
      item.request().method() === "GET",
  );
  await page.locator('form:has(input[name="containerNo"]) button[type="submit"]').click();
  expect((await response).status()).toBe(200);
  const card = page.locator(`[data-pod-container="${containerNo}"]`);
  await expect(card).toBeVisible();
  return card;
}

async function cleanup(request: APIRequestContext, run: RunState): Promise<void> {
  if (run.payContainerIds.length) {
    runSql(
      `BEGIN;
DELETE FROM pay_container_containers WHERE pay_container_id = ANY(string_to_array(:'pays', ','));
DELETE FROM pay_containers WHERE id = ANY(string_to_array(:'pays', ','));
COMMIT;`,
      { pays: run.payContainerIds.join(",") },
    );
  }
  const token = run.importIds.length
    ? await loginForAccessToken(request, {
        email: E2E_ADMIN_EMAIL,
        password: E2E_ADMIN_PASSWORD,
      })
    : "";
  for (const importId of run.importIds) {
    const removed = await request.delete(`/api/imports/${importId}`, {
      data: { reason: "FILE_UPLOAD_04_E2E_CLEANUP" },
      headers: authHeaders(token),
    });
    expect(removed.status(), "import cleanup").toBe(200);
  }
  if (run.importIds.length) purgeDeletedImports(run.importIds);
  if (run.createdFcId) {
    runSql(
      `BEGIN;
DELETE FROM fulfillment_center_audit_events WHERE fulfillment_center_id = :'fc';
DELETE FROM fulfillment_centers WHERE id = :'fc';
COMMIT;`,
      { fc: run.createdFcId },
    );
  }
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
