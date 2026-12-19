import {
  expect,
  request as playwrightRequest,
  test,
  type APIRequestContext,
  type APIResponse,
  type CDPSession,
  type Page,
} from "@playwright/test";
import { createHash, randomBytes } from "node:crypto";
import { existsSync, rmSync } from "node:fs";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import http from "node:http";
import path from "node:path";
import { gunzipSync } from "node:zlib";
import {
  cleanupContainerFixtures,
  generatedFileStoragePath,
  importStoragePath,
  runSql,
} from "./fixtures/db-fixture";
import {
  createDerivedSampleWorkbook,
  uniquePolicyContainerNo,
} from "./real-workbook-fixture";

// PUBLIC-DEPLOY-11: browser caching of content-hashed /_next/static/ files and
// JSON compression on both production nginx listeners (LAN 80, public 8080).
// Run only through scripts/run-public-deploy-11-ingress-performance.sh, which
// starts the public profile with the PUBLIC-DEPLOY-09 Access emulator, creates
// a disposable administrator, runs the phases prepare -> check -> cleanup and
// reads the nginx access log for the browser windows.
//
// Header and compression checks use node:http straight to nginx, so duplicate
// headers stay visible and nothing is decompressed behind the test's back.
// Assertions never print hostnames other than the test doubles, credentials or
// business data.

const phase = process.env.PUBLIC_DEPLOY_11_PHASE ?? "check";
const evidenceDir = path.resolve(__dirname, "../test-results/public-deploy-11");
const fixtureFile = path.join(evidenceDir, "fixture.json");
const accessCookie = "CF_Authorization";
const STATIC_IMMUTABLE = "public, max-age=31536000, immutable";
const STORAGE_ROOT = "/workspace/storage/";
const FC_CODE = "YEG2";
// A real plan with lines for FC_CODE (also used by pod-documents.spec.ts).
const SAMPLE = { containerNo: "TEMU7148593", file: "TEMU7148593 UNLOADING PLAN.xlsx" } as const;
// The real legacy .xls list (FILE-UPLOAD-02); only uploaded and downloaded.
const XLS_SAMPLE = path.resolve(__dirname, "../../..", "samples/unloading-plans/ECMU6316061B.xls");
const FILE_PREFIX = "public-deploy-11-";

const SECURITY_HEADERS: Record<string, string> = {
  "permissions-policy": "camera=(self), geolocation=(), microphone=()",
  "referrer-policy": "strict-origin-when-cross-origin",
  "x-content-type-options": "nosniff",
  "x-frame-options": "DENY",
};
const HSTS = "max-age=31536000; includeSubDomains";

interface Ingress {
  extraHeaders: Record<string, string>;
  host: string;
  hsts: boolean;
  name: "lan" | "public";
  origin: string;
  port: number;
}

interface Fixture {
  containerId: string;
  containerNo: string;
  createdFcId: string | null;
  importIds: { xls: string; xlsx: string };
  labelFileId: string;
  podId: string;
  podRevisionNo: number;
  reportFileId: string;
}

interface RawResponse {
  body: Buffer;
  rawHeaders: string[];
  status: number;
}

function requiredEnv(name: string): string {
  const value = process.env[name];
  if (!value) throw new Error(`${name} is required; run scripts/run-public-deploy-11-ingress-performance.sh`);
  return value;
}

// Resolved lazily: Playwright also loads this file to list tests, and the
// phases that do not need a value must not fail on it.
const env = {
  get email() {
    return requiredEnv("E2E_ADMIN_EMAIL");
  },
  get lanUrl() {
    return requiredEnv("PUBLIC_DEPLOY_11_LAN_URL");
  },
  get password() {
    return requiredEnv("E2E_ADMIN_PASSWORD");
  },
  get publicUrl() {
    return requiredEnv("PUBLIC_DEPLOY_11_PUBLIC_URL");
  },
  get userId() {
    return requiredEnv("PUBLIC_DEPLOY_11_USER_ID");
  },
};

function ingresses(): Ingress[] {
  // The public listener is reached the way cloudflared reaches it: plain HTTP
  // to nginx:8080 with the public Host and a CF-Connecting-IP.
  return [
    {
      extraHeaders: { "CF-Connecting-IP": "198.51.100.44" },
      host: new URL(env.publicUrl).host,
      hsts: true,
      name: "public",
      origin: env.publicUrl,
      port: 8080,
    },
    {
      extraHeaders: {},
      host: new URL(env.lanUrl).host,
      hsts: false,
      name: "lan",
      origin: env.lanUrl,
      port: 80,
    },
  ];
}

const spkiAllowList = process.env.PUBLIC_DEPLOY_11_SPKI;
test.use({
  // Chromium never stores a response whose certificate has an error, so the
  // emulator's self-signed certificate is trusted by its public key instead of
  // ignoring HTTPS errors (a real visitor sees Cloudflare's trusted certificate).
  launchOptions: {
    args: spkiAllowList ? [`--ignore-certificate-errors-spki-list=${spkiAllowList}`] : [],
  },
});

// ---------------------------------------------------------------- prepare --

test("prepare real fixtures: report, labels, .xlsx and .xls originals, POD", async () => {
  test.skip(phase !== "prepare", "prepare phase only");
  const testInfo = test.info();
  test.setTimeout(600_000);
  const api = await playwrightRequest.newContext({ baseURL: env.lanUrl });
  try {
    await apiLogin(api, env.lanUrl);
    const headers = await mutationHeaders(api, env.lanUrl);

    const containerNo = uniquePolicyContainerNo();
    const workbook = await createDerivedSampleWorkbook(testInfo, SAMPLE.file, SAMPLE.containerNo, containerNo);
    const xlsxImportId = await uploadImport(api, headers, await readFile(workbook), `${FILE_PREFIX}${containerNo}.xlsx`,
      "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet");
    const parsed = await api.post(`/api/imports/${xlsxImportId}/parse`, { headers, timeout: 180_000 });
    await expectStatus(parsed, 201);
    const containers = ((await parsed.json()) as { containers: Array<{ id: string; containerNo: string }> }).containers;
    expect(containers).toHaveLength(1);
    const containerId = containers[0]!.id;
    expect(containers[0]!.containerNo).toBe(containerNo);

    await expectStatus(await api.post(`/api/containers/${containerId}/generate-report`, { headers, timeout: 180_000 }), 201);
    await expectStatus(await api.post(`/api/containers/${containerId}/generate-labels`, { headers, timeout: 180_000 }), 201);
    const listed = await api.get(`/api/containers/${containerId}/files`);
    await expectStatus(listed, 200);
    const files = ((await listed.json()) as { items: Array<{ id: string; fileType: string; status: string }> }).items;
    const reportFileId = files.find((file) => file.fileType === "EXCEL_REPORT")?.id;
    const labelFileId = files.find((file) => file.fileType === "PALLET_LABEL_PDF")?.id;
    expect(reportFileId, "generated report").toBeTruthy();
    expect(labelFileId, "generated labels").toBeTruthy();

    // The real .xls with a new CFB transaction signature (header bytes 52-55,
    // unused by readers): same workbook, its own SHA-256.
    const xls = Buffer.from(await readFile(XLS_SAMPLE));
    randomBytes(4).copy(xls, 52);
    const xlsImportId = await uploadImport(api, headers, xls, `${FILE_PREFIX}${containerNo}.xls`, "application/vnd.ms-excel");

    // POD: the API requires Unloading Completion (a COMPLETED pay container).
    const payId = `pd11${containerId}`.slice(0, 40);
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
        link_id: `${payId}l`,
        pay_id: payId,
        pay_no: `E2E-PD11-${containerNo}`,
      },
    );
    const { fcId, createdFcId } = await ensureFulfillmentCenter(api, headers);
    const candidates = await api.get(
      `/api/pod-documents/candidates?fulfillmentCenterId=${encodeURIComponent(fcId)}&containerNo=${encodeURIComponent(containerNo)}`,
    );
    await expectStatus(candidates, 200);
    const lines = ((await candidates.json()) as { lines: Array<{ containerLineId: string }> }).lines;
    expect(lines.length, "POD candidate lines").toBeGreaterThan(0);
    const saved = await api.post("/api/pod-documents", {
      data: {
        appointmentAt: "2026-12-20T16:00:00.000Z",
        containers: [{ containerId, lines: lines.map((line) => ({ containerLineId: line.containerLineId })) }],
        fulfillmentCenterId: fcId,
        idempotencyKey: `pd11-${containerNo}`,
        isaId: "8800112233",
      },
      headers,
    });
    await expectStatus(saved, 201);
    const podId = ((await saved.json()) as { id: string }).id;
    const deadline = Date.now() + 180_000;
    let status = "QUEUED";
    while (Date.now() < deadline) {
      const detail = await api.get(`/api/pod-documents/${podId}`);
      await expectStatus(detail, 200);
      status = ((await detail.json()) as { currentRevision: { generationStatus: string } }).currentRevision.generationStatus;
      if (status !== "QUEUED" && status !== "RUNNING") break;
      await new Promise((resolve) => setTimeout(resolve, 1_000));
    }
    expect(status, "POD generation").toBe("GENERATED");

    const fixture: Fixture = {
      containerId,
      containerNo,
      createdFcId,
      importIds: { xls: xlsImportId, xlsx: xlsxImportId },
      labelFileId: labelFileId!,
      podId,
      podRevisionNo: 1,
      reportFileId: reportFileId!,
    };
    await mkdir(evidenceDir, { recursive: true });
    await writeFile(fixtureFile, JSON.stringify(fixture, null, 2));
  } finally {
    await api.dispose();
  }
});

// ------------------------------------------------------------------ check --

test("content-hashed /_next/static/ files keep only the Next.js immutable header on both listeners", async () => {
  test.skip(phase !== "check", "check phase only");
  const evidence: Record<string, unknown> = {};
  for (const ingress of ingresses()) {
    const assets = await staticAssets(ingress);
    for (const asset of assets) {
      const response = await raw(ingress, asset, { headers: { "Accept-Encoding": "gzip", Via: "1.1 test" } });
      const cacheControl = headerValues(response, "cache-control");
      evidence[`${ingress.name} ${asset}`] = { cacheControl, status: response.status };
      expect.soft(response.status, `${ingress.name} ${asset} status`).toBe(200);
      expect.soft(cacheControl, `${ingress.name} ${asset} Cache-Control`).toEqual([STATIC_IMMUTABLE]);
      expectSecurityHeaders(response, ingress, asset);
    }
    const missing = `/_next/static/chunks/pd11-missing-${randomBytes(6).toString("hex")}.js`;
    const notFound = await raw(ingress, missing, { headers: { "Accept-Encoding": "gzip" } });
    const missingCache = headerValues(notFound, "cache-control");
    evidence[`${ingress.name} missing static`] = { cacheControl: missingCache, status: notFound.status };
    expect.soft(notFound.status, `${ingress.name} missing static status`).toBe(404);
    expect.soft(directives(missingCache), `${ingress.name} missing static no-store`).toContain("no-store");
    expect.soft(directives(missingCache), `${ingress.name} missing static not immutable`).not.toContain("immutable");
    expectSecurityHeaders(notFound, ingress, "missing static");
  }
  await writeEvidence("static-headers", evidence);
});

test("every other response keeps no-store on both listeners", async () => {
  test.skip(phase !== "check", "check phase only");
  test.setTimeout(180_000);
  const fixture = await readFixture();
  const evidence: Record<string, unknown> = {};
  for (const ingress of ingresses()) {
    const cookie = await rawLogin(ingress);
    // status null: any status; dot segments must not borrow the static rule.
    const cases: Array<{ name: string; path: string; cookie?: string; headers?: Record<string, string>; status: number[] | null }> = [
      { name: "login page", path: "/login", status: [200] },
      { name: "signed-in page", path: "/containers", cookie, status: [200] },
      { name: "RSC request", path: "/containers", cookie, headers: { RSC: "1" }, status: [200] },
      { name: "protected page redirect", path: "/containers", status: [302, 303, 307, 308] },
      { name: "API JSON", path: `/api/pallets?containerId=${fixture.containerId}`, cookie, status: [200] },
      ...downloadCases(fixture).map((download) => ({ cookie, name: download.name, path: download.path, status: [200] })),
      { name: "favicon", path: "/favicon.ico", status: [200] },
      { name: "public image", path: "/images/logos/compact-mark.png", status: [200] },
      { cookie, name: "dot segment under /_next/static/", path: "/_next/static/../login", status: null },
      { cookie, name: "encoded dot segment under /_next/static/", path: "/_next/static/%2e%2e/containers", status: null },
    ];
    for (const item of cases) {
      const response = await raw(ingress, item.path, {
        cookie: item.cookie,
        headers: { "Accept-Encoding": "gzip", Via: "1.1 test", ...item.headers },
      });
      const cacheControl = headerValues(response, "cache-control");
      evidence[`${ingress.name} ${item.name}`] = { cacheControl, status: response.status };
      if (item.status) expect.soft(item.status, `${ingress.name} ${item.name} status`).toContain(response.status);
      expect.soft(directives(cacheControl), `${ingress.name} ${item.name} no-store`).toContain("no-store");
      expect.soft(directives(cacheControl), `${ingress.name} ${item.name} not immutable`).not.toContain("immutable");
    }

    const health = await raw(ingress, "/api/health", { headers: { "Accept-Encoding": "gzip", Via: "1.1 test" } });
    evidence[`${ingress.name} /api/health`] = { cacheControl: headerValues(health, "cache-control"), status: health.status };
    expect.soft(health.status, `${ingress.name} /api/health status`).toBe(200);
    expect.soft(headerValues(health, "cache-control"), `${ingress.name} /api/health exactly no-store`).toEqual(["no-store"]);

    const oversize = await raw(ingress, "/api/imports", {
      headers: { "Content-Length": "104857601", "Content-Type": "application/octet-stream" },
      method: "POST",
    });
    evidence[`${ingress.name} 413`] = { cacheControl: headerValues(oversize, "cache-control"), status: oversize.status };
    expect.soft(oversize.status, `${ingress.name} oversize status`).toBe(413);
    expect.soft(headerValues(oversize, "cache-control"), `${ingress.name} 413 no-store`).toEqual(["no-store"]);
    expect.soft(JSON.parse(oversize.body.toString("utf8")) as unknown, `${ingress.name} 413 body`).toEqual({
      code: "PAYLOAD_TOO_LARGE",
      details: {},
      message: "PAYLOAD_TOO_LARGE",
    });
  }
  await writeEvidence("no-store", evidence);
});

test("signed-in API JSON is gzip-compressed by nginx, also behind a Via header", async () => {
  test.skip(phase !== "check", "check phase only");
  const fixture = await readFixture();
  const evidence: Record<string, unknown> = {};
  const jsonPath = `/api/pallets?containerId=${fixture.containerId}`;
  for (const ingress of ingresses()) {
    const cookie = await rawLogin(ingress);
    const plain = await raw(ingress, jsonPath, { cookie });
    expect(plain.status, `${ingress.name} plain status`).toBe(200);
    expect(plain.body.length, "the JSON used for the check must be at least 1 KB").toBeGreaterThanOrEqual(1024);
    expect.soft(headerValues(plain, "content-encoding"), `${ingress.name} no Accept-Encoding -> identity`).toEqual([]);
    JSON.parse(plain.body.toString("utf8"));
    const record: Record<string, unknown> = { identityBytes: plain.body.length };
    const variants: Array<{ headers: Record<string, string>; name: string }> = [
      { headers: { "Accept-Encoding": "gzip", Via: "1.1 test" }, name: "gzip+via" },
      { headers: { "Accept-Encoding": "gzip" }, name: "gzip" },
    ];
    for (const variant of variants) {
      const compressed = await raw(ingress, jsonPath, { cookie, headers: variant.headers });
      const encoding = headerValues(compressed, "content-encoding");
      const vary = directives(headerValues(compressed, "vary"));
      record[variant.name] = { bytes: compressed.body.length, contentEncoding: encoding, vary };
      expect.soft(compressed.status, `${ingress.name} ${variant.name} status`).toBe(200);
      expect.soft(encoding, `${ingress.name} ${variant.name} Content-Encoding`).toEqual(["gzip"]);
      expect.soft(vary, `${ingress.name} ${variant.name} Vary`).toContain("accept-encoding");
      if (encoding.length === 1 && encoding[0] === "gzip") {
        expect.soft(gunzipSync(compressed.body).equals(plain.body), `${ingress.name} ${variant.name} decodes to the identity body`).toBe(true);
      }
    }
    evidence[ingress.name] = record;
  }
  await writeEvidence("json-gzip", evidence);
});

test("HTML and RSC responses carry exactly one gzip layer from Next.js", async () => {
  test.skip(phase !== "check", "check phase only");
  const evidence: Record<string, unknown> = {};
  for (const ingress of ingresses()) {
    const cookie = await rawLogin(ingress);
    for (const item of [
      { kind: "html", name: "login page", path: "/login" },
      { cookie, kind: "html", name: "signed-in page", path: "/containers" },
      { cookie, headers: { RSC: "1" }, kind: "rsc", name: "RSC request", path: "/containers" },
    ] as const) {
      const response = await raw(ingress, item.path, {
        cookie: "cookie" in item ? item.cookie : undefined,
        headers: { "Accept-Encoding": "gzip", Via: "1.1 test", ...("headers" in item ? item.headers : {}) },
      });
      const encoding = headerValues(response, "content-encoding");
      evidence[`${ingress.name} ${item.name}`] = { contentEncoding: encoding, status: response.status };
      expect.soft(response.status, `${ingress.name} ${item.name} status`).toBe(200);
      expect.soft(encoding, `${ingress.name} ${item.name} one gzip layer`).toEqual(["gzip"]);
      if (encoding.length !== 1) continue;
      const decoded = gunzipSync(response.body);
      expect.soft(decoded[0] === 0x1f && decoded[1] === 0x8b, `${ingress.name} ${item.name} not gzip twice`).toBe(false);
      const text = new TextDecoder("utf-8", { fatal: true }).decode(decoded);
      if (item.kind === "html") {
        expect.soft(text.toLowerCase(), `${ingress.name} ${item.name} HTML`).toContain("<html");
      } else {
        expect.soft(headerValues(response, "content-type").join(","), `${ingress.name} RSC type`).toContain("text/x-component");
        expect.soft(text.length, `${ingress.name} RSC payload`).toBeGreaterThan(0);
      }
    }
  }
  await writeEvidence("html-rsc-encoding", evidence);
});

test("downloads pass through nginx byte for byte, without added compression", async () => {
  test.skip(phase !== "check", "check phase only");
  test.setTimeout(180_000);
  const fixture = await readFixture();
  const evidence: Record<string, unknown> = {};
  const seen = new Map<string, { contentDisposition: string[]; contentType: string[] }>();
  for (const ingress of ingresses()) {
    const cookie = await rawLogin(ingress);
    for (const download of downloadCases(fixture)) {
      const response = await raw(ingress, download.path, {
        cookie,
        headers: { "Accept-Encoding": "gzip, deflate, br", Via: "1.1 test" },
      });
      const contentEncoding = headerValues(response, "content-encoding");
      const contentDisposition = headerValues(response, "content-disposition");
      const contentType = headerValues(response, "content-type");
      const bytes = contentEncoding.length === 1 && contentEncoding[0] === "gzip" ? gunzipSync(response.body) : response.body;
      const sha256 = createHash("sha256").update(bytes).digest("hex");
      const stored = createHash("sha256").update(await readFile(download.storagePath())).digest("hex");
      evidence[`${ingress.name} ${download.name}`] = {
        bytes: response.body.length,
        cacheControl: headerValues(response, "cache-control"),
        contentDisposition: contentDisposition.map(redactFilename),
        contentEncoding: contentEncoding.length ? contentEncoding : ["none"],
        contentType,
        sha256MatchesStorage: sha256 === stored,
        status: response.status,
      };
      expect.soft(response.status, `${ingress.name} ${download.name} status`).toBe(200);
      expect.soft(contentEncoding, `${ingress.name} ${download.name} no added Content-Encoding`).toEqual([]);
      expect.soft(sha256 === stored, `${ingress.name} ${download.name} SHA-256 equals the stored file`).toBe(true);
      expect.soft(contentDisposition.length, `${ingress.name} ${download.name} Content-Disposition`).toBe(1);
      const previous = seen.get(download.name);
      if (previous) {
        expect.soft(contentDisposition, `${download.name} same Content-Disposition on both listeners`).toEqual(previous.contentDisposition);
        expect.soft(contentType, `${download.name} same Content-Type on both listeners`).toEqual(previous.contentType);
      } else {
        seen.set(download.name, { contentDisposition, contentType });
      }
    }
  }
  await writeEvidence("downloads", evidence);
});

test("Chromium keeps /_next/static/ between loads through the HTTPS Access emulator", async ({ browser }) => {
  test.skip(phase !== "check", "check phase only");
  test.setTimeout(180_000);
  const publicUrl = env.publicUrl;
  const origin = new URL(publicUrl).origin;
  const api = await playwrightRequest.newContext({
    baseURL: publicUrl,
    ignoreHTTPSErrors: true,
    storageState: {
      cookies: [
        {
          domain: new URL(publicUrl).hostname,
          expires: -1,
          httpOnly: true,
          name: accessCookie,
          path: "/",
          sameSite: "Lax",
          secure: true,
          value: "emulated-valid",
        },
      ],
      origins: [],
    },
  });
  // No ignoreHTTPSErrors: the certificate must be trusted, or nothing is cached.
  const context = await browser.newContext({ baseURL: publicUrl, viewport: { height: 900, width: 1366 } });
  const evidence: Record<string, unknown> = {};
  try {
    await apiLogin(api, publicUrl);
    await context.addCookies([
      ...(await api.storageState()).cookies,
      { name: "bestar_locale", sameSite: "Lax", url: origin, value: "en" },
    ]);
    const mark = async (name: string) => {
      const response = await api.get(`/api/health?pd11-window=${name}`);
      expect(response.status(), `window marker ${name}`).toBe(200);
    };

    const page = await context.newPage();
    const first = await measureWindow(page, "first", mark, () => page.goto("/containers", { waitUntil: "networkidle" }));
    const refresh = await measureWindow(page, "refresh", mark, () => page.reload({ waitUntil: "networkidle" }));
    await page.close();
    const reopened = await context.newPage();
    const reopen = await measureWindow(reopened, "reopen", mark, () => reopened.goto("/containers", { waitUntil: "networkidle" }));
    Object.assign(evidence, { first: first.summary, refresh: refresh.summary, reopen: reopen.summary });

    expect(first.documentSecurityState, "the emulator certificate is trusted").toBe("secure");
    expect(first.staticFromNetwork.size, "first load fetches /_next/static/ from the origin").toBeGreaterThan(0);
    for (const window of [refresh, reopen]) {
      const repeated = [...window.staticFromNetwork].filter((url) => first.staticSeen.has(url));
      expect.soft(repeated, `${window.name}: static files already loaded must come from the browser cache`).toEqual([]);
      expect.soft(window.staticFromCache.size, `${window.name}: static files from the browser cache`).toBeGreaterThan(0);
      expect.soft(window.documentFromNetwork, `${window.name}: the HTML document reaches the origin`).toBe(true);
      expect.soft(window.apiFromNetwork, `${window.name}: /api requests reach the origin`).toBeGreaterThan(0);
    }
  } finally {
    await writeEvidence("browser", evidence);
    await context.close();
    await api.dispose();
  }
});

// ---------------------------------------------------------------- cleanup --

test("cleanup: remove every row and file this run created", async () => {
  test.skip(phase !== "cleanup", "cleanup phase only");
  test.setTimeout(300_000);
  const userId = env.userId;
  const importIds = lines(
    runSql(
      `SELECT id FROM import_files WHERE imported_by_id = :'user_id' OR original_filename LIKE :'prefix';`,
      { prefix: `${FILE_PREFIX}%`, user_id: userId },
    ),
  );
  const containerNos = importIds.length
    ? lines(
        runSql(`SELECT container_no FROM containers WHERE import_file_id = ANY(string_to_array(:'ids', ','));`, {
          ids: importIds.join(","),
        }),
      )
    : [];
  const podIds = lines(
    runSql(
      `SELECT id FROM pod_documents WHERE created_by_id = :'user_id'
       UNION
       SELECT r.pod_document_id FROM pod_revisions r
         JOIN pod_revision_containers c ON c.revision_id = r.id
         JOIN containers k ON k.id = c.container_id
        WHERE k.container_no = ANY(string_to_array(:'nos', ','));`,
      { nos: containerNos.join(","), user_id: userId },
    ),
  ).filter((id) => /^[a-z0-9]+$/.test(id));
  if (podIds.length) {
    runSql(
      `BEGIN;
CREATE TEMP TABLE run_revisions ON COMMIT DROP AS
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
COMMIT;`,
      { pods: podIds.join(",") },
    );
    for (const podId of podIds) {
      const directory = `${STORAGE_ROOT}pod-documents/${podId}`;
      if (existsSync(directory)) rmSync(directory, { force: true, recursive: true });
    }
  }
  await cleanupContainerFixtures({ containerNos, importIds });
  runSql(
    `BEGIN;
CREATE TEMP TABLE run_fcs ON COMMIT DROP AS
  SELECT id FROM fulfillment_centers WHERE created_by_id = :'user_id';
DELETE FROM fulfillment_center_audit_events WHERE fulfillment_center_id IN (SELECT id FROM run_fcs);
DELETE FROM fulfillment_centers WHERE id IN (SELECT id FROM run_fcs);
COMMIT;`,
    { user_id: userId },
  );
  const left = runSql(
    `SELECT (SELECT COUNT(*) FROM import_files WHERE imported_by_id = :'user_id' OR original_filename LIKE :'prefix')
          + (SELECT COUNT(*) FROM pod_documents WHERE created_by_id = :'user_id')
          + (SELECT COUNT(*) FROM fulfillment_centers WHERE created_by_id = :'user_id')
          + (SELECT COUNT(*) FROM pay_containers WHERE pay_container_no LIKE 'E2E-PD11-%');`,
    { prefix: `${FILE_PREFIX}%`, user_id: userId },
  ).trim();
  expect(left, "rows left by PUBLIC-DEPLOY-11").toBe("0");
  if (existsSync(fixtureFile)) rmSync(fixtureFile);
});

// ---------------------------------------------------------------- helpers --

interface WindowResult {
  apiFromNetwork: number;
  documentFromNetwork: boolean;
  documentSecurityState: string | null;
  name: string;
  staticFromCache: Set<string>;
  staticFromNetwork: Set<string>;
  staticSeen: Set<string>;
  summary: Record<string, number | string | boolean | null>;
}

async function measureWindow(
  page: Page,
  name: string,
  mark: (name: string) => Promise<void>,
  load: () => Promise<unknown>,
): Promise<WindowResult> {
  const cdp: CDPSession = await page.context().newCDPSession(page);
  await cdp.send("Network.enable");
  const urls = new Map<string, { type: string; url: string }>();
  const fromCache = new Set<string>();
  const responses = new Map<string, { securityState: string; status: number }>();
  const finished = new Map<string, number>();
  cdp.on("Network.requestWillBeSent", (event) => urls.set(event.requestId, { type: event.type ?? "", url: event.request.url }));
  cdp.on("Network.requestServedFromCache", (event) => fromCache.add(event.requestId));
  cdp.on("Network.responseReceived", (event) => {
    if (event.response.fromDiskCache || event.response.fromServiceWorker || event.response.fromPrefetchCache) {
      fromCache.add(event.requestId);
    }
    responses.set(event.requestId, { securityState: event.response.securityState, status: event.response.status });
  });
  cdp.on("Network.loadingFinished", (event) => finished.set(event.requestId, event.encodedDataLength));

  await mark(`${name}-start`);
  await load();
  // A same-URL signed-in API call from the page: no-store, so it must reach nginx.
  const apiStatus = await page.evaluate(async () => (await fetch("/api/auth/me", { credentials: "include" })).status);
  expect(apiStatus, `${name}: /api/auth/me`).toBe(200);
  await page.waitForLoadState("networkidle");
  await mark(`${name}-end`);
  await cdp.detach();

  const result: WindowResult = {
    apiFromNetwork: 0,
    documentFromNetwork: false,
    documentSecurityState: null,
    name,
    staticFromCache: new Set(),
    staticFromNetwork: new Set(),
    staticSeen: new Set(),
    summary: {},
  };
  let networkBytes = 0;
  let staticNetworkBytes = 0;
  for (const [requestId, request] of urls) {
    const pathname = new URL(request.url).pathname;
    const cached = fromCache.has(requestId);
    const bytes = cached ? 0 : (finished.get(requestId) ?? 0);
    networkBytes += bytes;
    if (pathname.startsWith("/_next/static/")) {
      result.staticSeen.add(request.url);
      if (cached) result.staticFromCache.add(request.url);
      else {
        result.staticFromNetwork.add(request.url);
        staticNetworkBytes += bytes;
      }
    } else if (request.type === "Document" && !cached) {
      result.documentFromNetwork = true;
      result.documentSecurityState = responses.get(requestId)?.securityState ?? null;
    } else if (pathname.startsWith("/api/") && !cached) {
      result.apiFromNetwork += 1;
    }
  }
  result.summary = {
    apiFromNetwork: result.apiFromNetwork,
    documentFromNetwork: result.documentFromNetwork,
    documentSecurityState: result.documentSecurityState,
    networkBytes,
    staticFromCache: result.staticFromCache.size,
    staticFromNetwork: result.staticFromNetwork.size,
    staticNetworkBytes,
  };
  return result;
}

function downloadCases(fixture: Fixture): Array<{ name: string; path: string; storagePath: () => string }> {
  return [
    {
      name: "report Excel",
      path: `/containers/${fixture.containerId}/files/${fixture.reportFileId}/download`,
      storagePath: () => generatedFileStoragePath(fixture.reportFileId),
    },
    {
      name: "label PDF",
      path: `/containers/${fixture.containerId}/files/${fixture.labelFileId}/download`,
      storagePath: () => generatedFileStoragePath(fixture.labelFileId),
    },
    {
      name: "original .xlsx",
      path: `/imports/${fixture.importIds.xlsx}/original/download`,
      storagePath: () => importStoragePath(fixture.importIds.xlsx),
    },
    {
      name: "original .xls",
      path: `/imports/${fixture.importIds.xls}/original/download`,
      storagePath: () => importStoragePath(fixture.importIds.xls),
    },
    {
      name: "POD PDF",
      path: `/pod/${fixture.podId}/revisions/${fixture.podRevisionNo}/pdf`,
      storagePath: () => podPdfStoragePath(fixture.podId, fixture.podRevisionNo),
    },
  ];
}

function podPdfStoragePath(podId: string, revisionNo: number): string {
  const value = runSql(
    `SELECT g.storage_path FROM pod_revisions r JOIN generated_files g ON g.id = r.pdf_file_id
      WHERE r.pod_document_id = :'pod_id' AND r.revision_no = :'revision_no';`,
    { pod_id: podId, revision_no: String(revisionNo) },
  ).trim();
  expect(value.startsWith(STORAGE_ROOT) && !value.includes(".."), "POD PDF storage path").toBe(true);
  return value;
}

async function staticAssets(ingress: Ingress): Promise<string[]> {
  const login = await raw(ingress, "/login", { headers: { "Accept-Encoding": "gzip" } });
  expect(login.status, `${ingress.name} /login`).toBe(200);
  const html = (headerValues(login, "content-encoding")[0] === "gzip" ? gunzipSync(login.body) : login.body).toString("utf8");
  const found = [...new Set(html.match(/\/_next\/static\/[^"'\s)\\]+\.(?:js|css)/g) ?? [])];
  const js = found.find((asset) => asset.endsWith(".js"));
  const css = found.find((asset) => asset.endsWith(".css"));
  expect(js, `${ingress.name} /login references a /_next/static/ script`).toBeTruthy();
  expect(css, `${ingress.name} /login references a /_next/static/ stylesheet`).toBeTruthy();
  return [js!, css!];
}

function expectSecurityHeaders(response: RawResponse, ingress: Ingress, label: string): void {
  for (const [name, value] of Object.entries(SECURITY_HEADERS)) {
    expect.soft(headerValues(response, name), `${ingress.name} ${label} ${name}`).toEqual([value]);
  }
  expect.soft(headerValues(response, "strict-transport-security"), `${ingress.name} ${label} HSTS`).toEqual(
    ingress.hsts ? [HSTS] : [],
  );
}

// One sign-in per listener and worker keeps the run far below the login rate limit.
const signedIn = new Map<Ingress["name"], string>();

async function rawLogin(ingress: Ingress): Promise<string> {
  const cached = signedIn.get(ingress.name);
  if (cached) return cached;
  const body = Buffer.from(JSON.stringify({ email: env.email, password: env.password }));
  for (let attempt = 1; ; attempt += 1) {
    const response = await raw(ingress, "/api/auth/login", {
      body,
      headers: { "Content-Length": String(body.length), "Content-Type": "application/json", Origin: ingress.origin },
      method: "POST",
    });
    if (response.status === 429 && attempt < 6) {
      await new Promise((resolve) => setTimeout(resolve, 15_000));
      continue;
    }
    expect(response.status, `${ingress.name} login`).toBe(201);
    const cookie = headerValues(response, "set-cookie")
      .map((value) => value.split(";")[0]!.trim())
      .filter((pair) => pair.includes("=") && !pair.endsWith("="))
      .join("; ");
    signedIn.set(ingress.name, cookie);
    return cookie;
  }
}

function raw(
  ingress: Ingress,
  requestPath: string,
  options: { body?: Buffer; cookie?: string; headers?: Record<string, string>; method?: string } = {},
): Promise<RawResponse> {
  return new Promise((resolve, reject) => {
    let settled = false;
    const request = http.request(
      {
        agent: false,
        headers: {
          Host: ingress.host,
          ...ingress.extraHeaders,
          ...(options.cookie ? { Cookie: options.cookie } : {}),
          ...options.headers,
        },
        host: "nginx",
        method: options.method ?? "GET",
        path: requestPath,
        port: ingress.port,
      },
      (response) => {
        const chunks: Buffer[] = [];
        response.on("data", (chunk: Buffer) => chunks.push(chunk));
        response.on("end", () => {
          settled = true;
          resolve({ body: Buffer.concat(chunks), rawHeaders: response.rawHeaders, status: response.statusCode ?? 0 });
        });
        response.on("error", (error) => {
          if (!settled) reject(error);
        });
      },
    );
    request.on("error", (error) => {
      if (!settled) reject(error);
    });
    request.setTimeout(120_000, () => request.destroy(new Error(`timeout ${ingress.name} ${requestPath}`)));
    if (options.body) request.write(options.body);
    request.end();
  });
}

function headerValues(response: RawResponse, name: string): string[] {
  const values: string[] = [];
  for (let index = 0; index < response.rawHeaders.length; index += 2) {
    if (response.rawHeaders[index]!.toLowerCase() === name) values.push(response.rawHeaders[index + 1]!);
  }
  return values;
}

function directives(values: string[]): string[] {
  return values.flatMap((value) => value.split(",").map((part) => part.trim().toLowerCase())).filter(Boolean);
}

function redactFilename(disposition: string): string {
  // Keep the disposition type and the file extension only; filenames carry
  // container numbers.
  const extension = /\.([a-z0-9]+)["';]?\s*(?:;|$)/i.exec(disposition)?.[1] ?? "?";
  return `${disposition.split(";")[0]!.trim()}; filename=*.${extension.toLowerCase()}`;
}

async function uploadImport(
  api: APIRequestContext,
  headers: Record<string, string>,
  buffer: Buffer,
  name: string,
  mimeType: string,
): Promise<string> {
  const uploaded = await api.post("/api/imports", { headers, multipart: { file: { buffer, mimeType, name } } });
  await expectStatus(uploaded, 201);
  return ((await uploaded.json()) as { id: string }).id;
}

async function ensureFulfillmentCenter(
  api: APIRequestContext,
  headers: Record<string, string>,
): Promise<{ createdFcId: string | null; fcId: string }> {
  const existing = runSql(
    `SELECT id || '|' || CASE WHEN active THEN 'active' ELSE 'inactive' END FROM fulfillment_centers WHERE code = :'code';`,
    { code: FC_CODE },
  ).trim();
  if (existing) {
    expect(existing.endsWith("|active"), "the local Fulfillment Center for the plan must be active").toBe(true);
    return { createdFcId: null, fcId: existing.split("|")[0]! };
  }
  const created = await api.post("/api/fulfillment-centers", {
    data: { address: "1 Synthetic Test Way, Testville, AB", code: FC_CODE, postalCode: "T0T 0T0" },
    headers,
  });
  await expectStatus(created, 201);
  const id = ((await created.json()) as { id: string }).id;
  return { createdFcId: id, fcId: id };
}

async function apiLogin(api: APIRequestContext, origin: string): Promise<void> {
  for (let attempt = 1; ; attempt += 1) {
    const response = await api.post("/api/auth/login", {
      data: { email: env.email, password: env.password },
      headers: { Origin: origin },
    });
    if (response.status() === 429 && attempt < 6) {
      const body = (await response.json().catch(() => ({}))) as { details?: { retryAfterSeconds?: number } };
      await new Promise((resolve) => setTimeout(resolve, ((body.details?.retryAfterSeconds ?? 2) + 1) * 1000));
      continue;
    }
    await expectStatus(response, 201);
    return;
  }
}

async function mutationHeaders(api: APIRequestContext, origin: string): Promise<Record<string, string>> {
  const csrf = (await api.storageState()).cookies.find((cookie) => cookie.name === "bestar_csrf")?.value;
  expect(csrf, "bestar_csrf cookie").toBeTruthy();
  return { Origin: origin, "X-CSRF-Token": csrf! };
}

async function expectStatus(response: APIResponse, status: number): Promise<void> {
  if (response.status() !== status) {
    const body = await response.text().catch(() => "");
    throw new Error(`${response.url()} returned ${response.status()}, expected ${status}: ${body.slice(0, 300)}`);
  }
}

async function readFixture(): Promise<Fixture> {
  return JSON.parse(await readFile(fixtureFile, "utf8")) as Fixture;
}

async function writeEvidence(name: string, value: unknown): Promise<void> {
  await mkdir(evidenceDir, { recursive: true });
  await writeFile(path.join(evidenceDir, `${name}.json`), `${JSON.stringify(value, null, 2)}\n`);
}

function lines(value: string): string[] {
  return value
    .split("\n")
    .map((line) => line.trim())
    .filter(Boolean);
}
