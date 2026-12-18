import { expect, test, type APIRequestContext } from "@playwright/test";
import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import path from "node:path";
import { purgeDeletedImports } from "./fixtures/db-fixture";
import { authHeaders, E2E_BASE_URL, loginThroughApi } from "./helpers";

// FILE-UPLOAD-03: the real ZCSU sample names its container only in the file
// name, with the consolidated marker B. After parse the system number has no
// B and the container shows the Consolidated / 拼柜 badge on the list and the
// detail page, and the list filter keeps or drops it. Only the container
// number from the file name and the badge are asserted.
const repoRoot = path.resolve(process.cwd(), "../..");
const sampleName = "ZCSU9025988B unloading plan.xlsx";
const samplePath = path.join(repoRoot, "samples", "unloading-plans", sampleName);
const systemContainerNo = "ZCSU9025988";

const copy = {
  en: {
    badge: "Consolidated",
    filterLabel: "Consolidated",
    only: "Consolidated only",
    exclude: "Not consolidated",
    submit: "Search and sort",
  },
  "zh-CN": {
    badge: "拼柜",
    filterLabel: "拼柜",
    only: "仅拼柜",
    exclude: "非拼柜",
    submit: "搜索并排序",
  },
} as const;

const sha256 = (bytes: Buffer) =>
  createHash("sha256").update(bytes).digest("hex");

async function removeImportsOf(
  request: APIRequestContext,
  token: string,
  fileSha256: string,
): Promise<void> {
  const items: Array<{ id: string; fileSha256: string }> = [];
  for (let offset = 0; ; offset += 100) {
    const listed = await request.get(`/api/imports?limit=100&offset=${offset}`, {
      headers: authHeaders(token),
    });
    expect(listed.status()).toBe(200);
    const page = ((await listed.json()) as {
      items: Array<{ id: string; fileSha256: string }>;
    }).items;
    items.push(...page);
    if (page.length < 100) break;
  }
  for (const item of items.filter((entry) => entry.fileSha256 === fileSha256)) {
    const removed = await request.delete(`/api/imports/${item.id}`, {
      data: { reason: "FILE_UPLOAD_03_E2E_CLEANUP" },
      headers: authHeaders(token),
    });
    expect(removed.status()).toBe(200);
  }
}

for (const locale of ["en", "zh-CN"] as const) {
  test(`consolidated badge and filter on the container list and detail in ${locale}`, async ({
    page,
    request,
  }) => {
    test.setTimeout(120_000);
    const bytes = await readFile(samplePath);
    const fileSha = sha256(bytes);
    const other = copy[locale === "en" ? "zh-CN" : "en"];
    const browserErrors: string[] = [];
    page.on("console", (message) => {
      if (message.type() === "error") browserErrors.push(message.text());
    });
    page.on("pageerror", (error) => browserErrors.push(error.message));

    const token = await loginThroughApi(page, request);
    await removeImportsOf(request, token, fileSha);
    const createdImportIds: string[] = [];
    await page.context().addCookies([
      {
        name: "bestar_locale",
        sameSite: "Lax",
        url: new URL(E2E_BASE_URL).origin,
        value: locale,
      },
    ]);

    try {
      const uploaded = await request.post("/api/imports", {
        headers: authHeaders(token),
        multipart: {
          file: {
            buffer: bytes,
            mimeType:
              "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
            name: sampleName,
          },
        },
      });
      expect(uploaded.status()).toBe(201);
      const importId = ((await uploaded.json()) as { id: string }).id;
      createdImportIds.push(importId);
      const parsed = await request.post(`/api/imports/${importId}/parse`, {
        headers: authHeaders(token),
      });
      expect(parsed.status()).toBe(201);
      const containers = ((await parsed.json()) as {
        containers: Array<{ id: string; containerNo: string }>;
      }).containers;
      expect(containers.map((item) => item.containerNo)).toEqual([
        systemContainerNo,
      ]);
      const containerId = containers[0].id;

      await page.goto(
        `/containers?containerNo=${systemContainerNo}&consolidated=true`,
        { waitUntil: "networkidle" },
      );
      await expect(page.locator("html")).toHaveAttribute("lang", locale);
      const row = page.locator(`tr[data-record-id="${containerId}"]`);
      await expect(row).toBeVisible();
      await expect(row.getByTestId("container-consolidated-badge")).toHaveText(
        copy[locale].badge,
      );
      await expect(row.getByText(other.badge, { exact: true })).toHaveCount(0);
      await expect(row).not.toContainText(`${systemContainerNo}B`);

      const filter = page.getByTestId("container-consolidated-filter");
      await expect(filter.locator("option:checked")).toHaveText(copy[locale].only);
      await expect(filter.locator("option")).toHaveText([
        locale === "en" ? "All containers" : "全部柜子",
        copy[locale].only,
        copy[locale].exclude,
      ]);
      await filter.selectOption("false");
      await page.getByRole("button", { name: copy[locale].submit }).click();
      await page.waitForURL(/consolidated=false/);
      await expect(page.locator(`tr[data-record-id="${containerId}"]`)).toHaveCount(0);

      await page.goto(`/containers/${containerId}`, { waitUntil: "networkidle" });
      const heading = page.getByRole("heading", { level: 1 });
      await expect(heading).toContainText(systemContainerNo);
      await expect(heading.getByTestId("container-consolidated-badge")).toHaveText(
        copy[locale].badge,
      );
      await expect(
        heading.getByTestId("container-consolidated-badge"),
      ).toHaveAttribute("title", locale === "en" ? /file name/ : /文件名/);
    } finally {
      await removeImportsOf(request, token, fileSha);
      purgeDeletedImports(createdImportIds);
    }
    expect(browserErrors, "console/page/hydration errors").toEqual([]);
  });
}
