import { expect, test, type APIRequestContext } from "@playwright/test";
import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import path from "node:path";
import { purgeDeletedImports } from "./fixtures/db-fixture";
import { authHeaders, E2E_BASE_URL, loginThroughApi } from "./helpers";

// FILE-UPLOAD-02: a legacy .xls unloading list is uploaded, preserved and
// downloaded through the real stack, once in English and once in Chinese.
// The fixture is the real customer .xls; only its filename, size and SHA-256
// are asserted. Its layout is not supported yet (FILE-UPLOAD-03).
const repoRoot = path.resolve(process.cwd(), "../..");
const realXlsPath = path.join(
  repoRoot,
  "samples",
  "unloading-plans",
  "ECMU6316061B.xls",
);
const realXlsName = "ECMU6316061B.xls";

const copy = {
  en: {
    hint: "Only .xlsx or .xls files are accepted. Selecting files stages them locally; click upload to send them to the real import API.",
    upload: /Upload 1 file/,
    uploaded: "Success",
    download: "Download original file",
    mismatch:
      "The file content does not match its extension. Upload the original .xlsx or .xls workbook without renaming it.",
  },
  "zh-CN": {
    hint: "仅接受 .xlsx 或 .xls 文件。选择文件后会先暂存在本地，点击上传后发送到真实导入 API。",
    upload: /上传 1 个文件/,
    uploaded: "成功",
    download: "下载原始文件",
    mismatch:
      "文件内容与扩展名不一致。请上传未改过扩展名的原始 .xlsx 或 .xls 工作簿。",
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
      data: { reason: "FILE_UPLOAD_02_E2E_CLEANUP" },
      headers: authHeaders(token),
    });
    expect(removed.status()).toBe(200);
  }
}

for (const locale of ["en", "zh-CN"] as const) {
  test(`legacy .xls upload, preservation and download in ${locale}`, async ({
    page,
    request,
  }) => {
    test.setTimeout(120_000);
    const original = await readFile(realXlsPath);
    const originalSha = sha256(original);
    const other = copy[locale === "en" ? "zh-CN" : "en"];
    const browserErrors: string[] = [];
    page.on("console", (message) => {
      if (message.type() === "error") browserErrors.push(message.text());
    });
    page.on("pageerror", (error) => browserErrors.push(error.message));

    const token = await loginThroughApi(page, request);
    await removeImportsOf(request, token, originalSha);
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
      await page.goto("/imports/new", { waitUntil: "networkidle" });
      await expect(page.locator("html")).toHaveAttribute("lang", locale);
      const input = page.locator("#import-files");
      await expect(input).toHaveAttribute("accept", /\.xls(,|$)/);
      await expect(page.getByText(copy[locale].hint, { exact: true })).toBeVisible();
      await expect(page.getByText(other.hint, { exact: true })).toHaveCount(0);

      // SYNTHETIC: zip bytes named .xls must be refused by content.
      await input.setInputFiles({
        name: "synthetic-zip-named.xls",
        mimeType: "application/vnd.ms-excel",
        buffer: Buffer.from("PK\u0003\u0004synthetic", "latin1"),
      });
      await page.getByRole("button", { name: copy[locale].upload }).click();
      await expect(page.getByText(copy[locale].mismatch, { exact: true })).toBeVisible();
      await expect(page.getByText(other.mismatch, { exact: true })).toHaveCount(0);
      await expect(
        page.getByText("IMPORT_FILE_CONTENT_MISMATCH", { exact: true }),
      ).toHaveCount(0);

      await input.setInputFiles(realXlsPath);
      await expect(page.getByText(realXlsName, { exact: true })).toBeVisible();
      const uploadResponse = page.waitForResponse(
        (response) =>
          new URL(response.url()).pathname === "/api/imports" &&
          response.request().method() === "POST",
      );
      await page.getByRole("button", { name: copy[locale].upload }).click();
      const response = await uploadResponse;
      expect(response.status()).toBe(201);
      const created = (await response.json()) as {
        id: string;
        originalFilename: string;
        fileSha256: string;
      };
      createdImportIds.push(created.id);
      expect(created.originalFilename).toBe(realXlsName);
      expect(created.fileSha256).toBe(originalSha);
      await expect(page.getByText(copy[locale].uploaded, { exact: true }).first())
        .toBeVisible();

      await page.goto(`/imports/${created.id}`, { waitUntil: "networkidle" });
      await expect(page.getByRole("heading", { name: realXlsName })).toBeVisible();
      const link = page.getByTestId("import-original-download");
      await expect(link).toHaveText(copy[locale].download);
      await expect(page.getByText(other.download, { exact: true })).toHaveCount(0);
      const downloadEvent = page.waitForEvent("download");
      await link.click();
      const download = await downloadEvent;
      expect(download.suggestedFilename()).toBe(realXlsName);
      const downloadedPath = await download.path();
      expect(sha256(await readFile(downloadedPath))).toBe(originalSha);
    } finally {
      await removeImportsOf(request, token, originalSha);
      purgeDeletedImports(createdImportIds);
    }
    // The SYNTHETIC mismatch upload is an intended 400; nothing else may log.
    const expectedRejection =
      "Failed to load resource: the server responded with a status of 400 (Bad Request)";
    expect(browserErrors.filter((error) => error === expectedRejection)).toHaveLength(1);
    expect(
      browserErrors.filter((error) => error !== expectedRejection),
      "console/page/hydration errors",
    ).toEqual([]);
  });
}
