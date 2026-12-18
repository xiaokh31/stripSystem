import {
  chromium,
  expect,
  test,
  type APIResponse,
  type Browser,
  type BrowserContext,
  type Page,
  type TestInfo,
} from "@playwright/test";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import {
  createDerivedSampleWorkbook,
  uniquePolicyContainerNo,
} from "./real-workbook-fixture";

// PUBLIC-DEPLOY-09: Web mobile scan behind an emulated Cloudflare Access edge.
// Run only through scripts/run-public-deploy-09-access-emulator.sh, which
// starts infra/docker/compose.public-access-emulator-test.yml, creates a
// disposable account and removes every row this spec creates.

const publicUrl = requiredEnv("PUBLIC_DEPLOY_09_PUBLIC_URL");
const email = requiredEnv("E2E_ADMIN_EMAIL");
const password = requiredEnv("E2E_ADMIN_PASSWORD");
const phase = process.env.PUBLIC_DEPLOY_09_PHASE ?? "scan";
const evidenceDir = path.resolve(__dirname, "../test-results/public-deploy-09");
const fixtureFile = path.join(evidenceDir, "fixture.json");
const cameraVideo = path.join(evidenceDir, "camera-qr.y4m");
const accessCookie = "CF_Authorization";
const locales = ["en", "zh-CN"] as const;
type Locale = (typeof locales)[number];

const PALLETS_PER_LOCALE = 10;
// A real plan whose largest destination yields at least PALLETS_PER_LOCALE
// pallets under the default 1.0 m x 1.2 m footprint (15 pallets).
const SCAN_SAMPLE = {
  containerNo: "CSNU7156192",
  file: "CSNU7156192 UNLOADING PLAN.xlsx",
} as const;

interface PalletFixture {
  containerDestinationId: string;
  destinationCode: string;
  id: string;
  palletNo: number;
  qrPayload: string;
}

interface LocaleFixture {
  containerId: string;
  containerNo: string;
  importId: string;
  loadJobId: string;
  loadNo: string;
  pallets: PalletFixture[];
}

type Fixture = Record<Locale, LocaleFixture>;

const copy = {
  en: {
    accepted: "Scan accepted",
    cameraDenied:
      "Camera permission was denied or unavailable. Use a scanner or manual input.",
    cameraButton: "Camera scan",
    edgeBannerTitle: "Identity check expired",
    edgeQueuedTitle: "Scan saved: identity check required",
    edgeSyncTitle: "Sync paused: identity check required",
    networkMessage: "The scanner could not reach the API.",
    offlineQueuedTitle: "Scan queued offline",
    scanInput: "Pallet QR scan",
    signInAgain: "Sign in again",
    submit: "Submit scan",
    sync: "Sync queue",
    uploadButton: /^Upload \d+ file\(s\)$/,
  },
  "zh-CN": {
    accepted: "扫码已接受",
    cameraDenied: "摄像头权限被拒绝或不可用。请使用扫码枪或手工输入。",
    cameraButton: "摄像头扫码",
    edgeBannerTitle: "身份验证已过期",
    edgeQueuedTitle: "扫码已保存，需重新登录身份验证",
    edgeSyncTitle: "同步已暂停，需重新登录身份验证",
    networkMessage: "扫码设备无法连接 API。",
    offlineQueuedTitle: "扫码已加入离线队列",
    scanInput: "托盘 QR 扫码",
    signInAgain: "重新登录",
    submit: "提交扫码",
    sync: "同步队列",
    uploadButton: /^上传 \d+ 个文件$/,
  },
} as const;

const infrastructureLeaks = [
  /CF_Authorization/i,
  /cloudflareaccess/i,
  /access-login-emulator/i,
  /cdn-cgi/i,
  /PUBLIC_EDGE_AUTH_REQUIRED/,
  /198\.51\.100\./,
];

test.use({
  baseURL: publicUrl,
  ignoreHTTPSErrors: true,
  viewport: { width: 390, height: 844 },
});

test("prepare real-workbook scan fixtures through the Access edge", async ({ browser }, testInfo) => {
  test.skip(phase !== "prepare", "prepare phase only");
  test.setTimeout(600_000);
  const context = await newEdgeContext(browser, "en");
  try {
    await apiLogin(context);
    const fixture = {} as Fixture;
    for (const locale of locales) {
      fixture[locale] = await prepareLocaleFixture(context, testInfo, locale);
    }
    await mkdir(evidenceDir, { recursive: true });
    await writeFile(fixtureFile, JSON.stringify(fixture, null, 2));
  } finally {
    await context.close();
  }
});

for (const locale of locales) {
  test(`Access expiry keeps mobile scans queued and syncs once after sign-in (${locale})`, async ({ browser }) => {
    test.skip(phase !== "scan", "scan phase only");
    test.setTimeout(300_000);
    const fixture = (await readFixture())[locale];
    const text = copy[locale];
    const other = copy[locale === "en" ? "zh-CN" : "en"];
    const [p1, p2, p3, p4, p5, p6, p7] = fixture.pallets;
    const observer = await newEdgeContext(browser, locale);
    const context = await newEdgeContext(browser, locale);
    const page = await context.newPage();
    const errors = collectErrors(page);
    try {
      await apiLogin(observer);
      await apiLogin(context);
      await openScanPage(page, fixture, locale);

      // 1. Normal scan through a valid Access session: one decrement.
      await submitScan(page, text, p1!.qrPayload);
      await expect(page.getByText(text.accepted, { exact: true })).toBeVisible({ timeout: 20_000 });
      await expectLoadedOnce(observer, fixture, [p1!]);

      // 2a. Access session expired (AJAX 401 from the edge).
      await expireAccess(context, "expired");
      await submitScan(page, text, p2!.qrPayload);
      await expectEdgeAuthQueued(page, text, other, 1);
      await expectLoadedOnce(observer, fixture, [p1!]);

      // 3. Full-page sign-in round trip, then sync: the queued scan lands once.
      await signInAgainAndReturn(page, fixture, text);
      await expectQueueCounts(page, locale, { pending: 1 });
      await page.getByRole("button", { name: text.sync }).click();
      await expectQueueCounts(page, locale, { pending: 0, synced: 1 });
      await expectLoadedOnce(observer, fixture, [p1!, p2!]);

      // 2b. Access session cookie missing (cross-origin login redirect).
      await expireAccess(context, "missing");
      await submitScan(page, text, p3!.qrPayload);
      await expectEdgeAuthQueued(page, text, other, 1);
      await expectLoadedOnce(observer, fixture, [p1!, p2!]);
      await signInAgainAndReturn(page, fixture, text);
      await page.getByRole("button", { name: text.sync }).click();
      await expectQueueCounts(page, locale, { pending: 0, synced: 2 });
      await expectLoadedOnce(observer, fixture, [p1!, p2!, p3!]);

      // 4. Access expires in the middle of a sync: the first item is synced
      // once, the rest stay queued, and the replay after sign-in is idempotent.
      await context.setOffline(true);
      for (const pallet of [p4!, p5!, p6!]) {
        await submitScan(page, text, pallet.qrPayload);
        await expect(page.getByText(text.offlineQueuedTitle, { exact: true })).toBeVisible();
      }
      await expectQueueCounts(page, locale, { pending: 3 });
      let syncRequests = 0;
      await page.route("**/api/load-jobs/*/scan", async (route) => {
        syncRequests += 1;
        if (syncRequests !== 1) {
          await route.fallback();
          return;
        }
        const response = await route.fetch();
        await expireAccess(context, "expired");
        await route.fulfill({ response });
      });
      await context.setOffline(false);
      await expect(page.getByText(text.edgeSyncTitle, { exact: true })).toBeVisible({ timeout: 20_000 });
      await expectQueueCounts(page, locale, { pending: 2, synced: 3 });
      await page.unroute("**/api/load-jobs/*/scan");
      const loadedAfterInterruption = await loadedPalletIds(observer, fixture);
      expect([p4!, p5!, p6!].filter((p) => loadedAfterInterruption.includes(p.id))).toHaveLength(1);
      await signInAgainAndReturn(page, fixture, text);
      await page.getByRole("button", { name: text.sync }).click();
      await expectQueueCounts(page, locale, { pending: 0, synced: 5 });
      await expectLoadedOnce(observer, fixture, [p1!, p2!, p3!, p4!, p5!, p6!]);

      // 5. A real network failure keeps the original offline behaviour.
      await page.route("**/api/load-jobs/*/scan", (route) => route.abort("internetdisconnected"));
      await submitScan(page, text, p7!.qrPayload);
      await expect(page.getByText(text.offlineQueuedTitle, { exact: true })).toBeVisible();
      await expect(page.getByText(text.edgeQueuedTitle, { exact: true })).toHaveCount(0);
      await expect(page.getByText(text.edgeBannerTitle, { exact: true })).toHaveCount(0);
      await page.unroute("**/api/load-jobs/*/scan");
      await page.getByRole("button", { name: text.sync }).click();
      await expectQueueCounts(page, locale, { pending: 0, synced: 6 });
      await expectLoadedOnce(observer, fixture, [p1!, p2!, p3!, p4!, p5!, p6!, p7!]);
      await expectSingleLanguage(page, other);
      expect(errors, "console/page/hydration errors").toEqual([]);
    } finally {
      await page.screenshot({ fullPage: true, path: path.join(evidenceDir, `mobile-scan-${locale}.png`) }).catch(() => undefined);
      await context.close();
      await observer.close();
    }
  });

  test(`Camera permission denied falls back to scanner and manual input (${locale})`, async ({ browser }) => {
    test.skip(phase !== "scan", "scan phase only");
    test.setTimeout(120_000);
    const fixture = (await readFixture())[locale];
    const text = copy[locale];
    const other = copy[locale === "en" ? "zh-CN" : "en"];
    const pallet = fixture.pallets[7]!;
    const observer = await newEdgeContext(browser, locale);
    const context = await newEdgeContext(browser, locale);
    const page = await context.newPage();
    try {
      await apiLogin(observer);
      await apiLogin(context);
      await openScanPage(page, fixture, locale);
      await page.getByRole("button", { name: text.cameraButton }).click();
      await expect(page.getByText(text.cameraDenied, { exact: true })).toBeVisible({ timeout: 20_000 });
      await expect(page.getByText(other.cameraDenied, { exact: true })).toHaveCount(0);
      await submitScan(page, text, pallet.qrPayload);
      await expect(page.getByText(text.accepted, { exact: true })).toBeVisible({ timeout: 20_000 });
      const loaded = await loadedPalletIds(observer, fixture);
      expect(loaded.filter((id) => id === pallet.id)).toHaveLength(1);
      await expectSingleLanguage(page, other);
    } finally {
      await context.close();
      await observer.close();
    }
  });

  test(`Office upload shows the global Access sign-in prompt (${locale})`, async ({ browser }) => {
    test.skip(phase !== "scan", "scan phase only");
    test.setTimeout(120_000);
    const text = copy[locale];
    const other = copy[locale === "en" ? "zh-CN" : "en"];
    const context = await newEdgeContext(browser, locale);
    const page = await context.newPage();
    let importPosts = 0;
    page.on("response", (response) => {
      if (response.request().method() === "POST" && new URL(response.url()).pathname === "/api/imports") {
        importPosts += 1;
      }
    });
    try {
      await apiLogin(context);
      await page.goto("/imports/new", { waitUntil: "networkidle" });
      await expect(page.locator("html")).toHaveAttribute("lang", locale);
      await expireAccess(context, "expired");
      await page.locator("#import-files").setInputFiles({
        buffer: Buffer.from("PUBLIC-DEPLOY-09 never reaches the origin"),
        mimeType: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
        name: "public-deploy-09-edge-check.xlsx",
      });
      await page.getByRole("button", { name: text.uploadButton }).click();
      await expect(page.getByText(text.edgeBannerTitle, { exact: true })).toBeVisible({ timeout: 20_000 });
      await expect(page.getByRole("button", { name: text.signInAgain })).toBeVisible();
      await expectSingleLanguage(page, other);
      await page.getByRole("button", { name: text.signInAgain }).click();
      await page.waitForURL(`${publicUrl}/imports/new`, { timeout: 20_000 });
      await expect(page.getByText(text.edgeBannerTitle, { exact: true })).toHaveCount(0);
      expect(importPosts, "the expired upload must not reach the origin").toBeGreaterThan(0);
    } finally {
      await context.close();
    }
  });
}

test("camera QR through jsQR and BarcodeDetector over public HTTPS", async () => {
  test.skip(phase !== "camera", "camera phase only");
  test.setTimeout(180_000);
  const fixture = await readFixture();
  // Chromium plays the runner-generated clip of a real pallet QR as the camera.
  const browser = await chromium.launch({
    args: [
      "--use-fake-device-for-media-stream",
      "--use-fake-ui-for-media-stream",
      `--use-file-for-fake-video-capture=${cameraVideo}`,
    ],
  });
  const cases: Array<{ locale: Locale; pallet: PalletFixture; nativeDetector: boolean }> = [
    // Linux Chromium has no BarcodeDetector: the fake camera exercises jsQR.
    { locale: "en", nativeDetector: false, pallet: fixture.en.pallets[8]! },
    // The native branch is wired with a test detector that reads the same
    // fake camera frames; real BarcodeDetector decoding is a device gate.
    { locale: "zh-CN", nativeDetector: true, pallet: fixture["zh-CN"].pallets[8]! },
  ];
  try {
  for (const { locale, nativeDetector, pallet } of cases) {
    const text = copy[locale];
    const observer = await newEdgeContext(browser, locale);
    const context = await newEdgeContext(browser, locale, ["camera"]);
    const page = await context.newPage();
    try {
      await apiLogin(observer);
      await apiLogin(context);
      if (nativeDetector) {
        await page.addInitScript((payload) => {
          class TestBarcodeDetector {
            static async getSupportedFormats() {
              return ["qr_code"];
            }
            async detect(source: HTMLVideoElement) {
              (window as unknown as { __nativeDetectorCalls: number }).__nativeDetectorCalls =
                ((window as unknown as { __nativeDetectorCalls?: number }).__nativeDetectorCalls ?? 0) + 1;
              return source.videoWidth > 0 ? [{ rawValue: payload }] : [];
            }
          }
          (window as unknown as { BarcodeDetector: unknown }).BarcodeDetector = TestBarcodeDetector;
        }, pallet.qrPayload);
      }
      const loadJob = locale === "en" ? fixture.en : fixture["zh-CN"];
      await openScanPage(page, loadJob, locale);
      expect(await page.evaluate(() => window.isSecureContext)).toBe(true);
      // The public listener must allow the camera for this origin only.
      const scanDocument = await context.request.get(`/mobile/load-jobs/${loadJob.loadJobId}/scan`, { maxRedirects: 0 });
      expect(scanDocument.headers()["permissions-policy"]).toContain("camera=(self)");
      expect(scanDocument.headers()["permissions-policy"]).toContain("microphone=()");
      await page.getByRole("button", { name: text.cameraButton }).click();
      await expect(page.getByText(text.accepted, { exact: true })).toBeVisible({ timeout: 45_000 });
      if (nativeDetector) {
        expect(await page.evaluate(() => (window as unknown as { __nativeDetectorCalls?: number }).__nativeDetectorCalls ?? 0)).toBeGreaterThan(0);
      }
      const loaded = await loadedPalletIds(observer, loadJob);
      expect(loaded.filter((id) => id === pallet.id)).toHaveLength(1);
    } finally {
      await page.screenshot({ path: path.join(evidenceDir, `camera-${locale}.png`) }).catch(() => undefined);
      await context.close();
      await observer.close();
    }
  }
  } finally {
    await browser.close();
  }
});

async function prepareLocaleFixture(
  context: BrowserContext,
  testInfo: TestInfo,
  locale: Locale,
): Promise<LocaleFixture> {
  const headers = await mutationHeaders(context);
  const containerNo = uniquePolicyContainerNo();
  const workbookPath = await createDerivedSampleWorkbook(
    testInfo,
    SCAN_SAMPLE.file,
    SCAN_SAMPLE.containerNo,
    containerNo,
  );
  const uploaded = await context.request.post("/api/imports", {
    headers,
    multipart: {
      file: {
        buffer: await readFile(workbookPath),
        mimeType: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
        name: `public-deploy-09-${locale}-${containerNo}.xlsx`,
      },
    },
  });
  await expectStatus(uploaded, 201);
  const importId = ((await uploaded.json()) as { id: string }).id;
  const parsed = await context.request.post(`/api/imports/${importId}/parse`, { headers, timeout: 120_000 });
  await expectStatus(parsed, 201);
  const containerId = ((await parsed.json()) as { containers: Array<{ id: string }> }).containers[0]!.id;
  const labels = await context.request.post(`/api/containers/${containerId}/generate-labels`, {
    headers,
    timeout: 180_000,
  });
  await expectStatus(labels, 201);
  const listed = await context.request.get(`/api/pallets?containerId=${encodeURIComponent(containerId)}`);
  await expectStatus(listed, 200);
  const allPallets = ((await listed.json()) as { items: PalletFixture[] }).items
    .slice()
    .sort((left, right) => left.palletNo - right.palletNo);
  // A load job plans one destination region: use the largest real destination.
  const byDestination = new Map<string, PalletFixture[]>();
  for (const pallet of allPallets) {
    byDestination.set(pallet.destinationCode, [...(byDestination.get(pallet.destinationCode) ?? []), pallet]);
  }
  const largest = [...byDestination.values()].sort((left, right) => right.length - left.length)[0] ?? [];
  expect(largest.length, "pallets of the largest real destination").toBeGreaterThanOrEqual(PALLETS_PER_LOCALE);
  const pallets = largest.slice(0, PALLETS_PER_LOCALE);
  const groups = new Map<string, PalletFixture[]>();
  for (const pallet of pallets) {
    groups.set(pallet.containerDestinationId, [...(groups.get(pallet.containerDestinationId) ?? []), pallet]);
  }
  const loadNo = `PD09-${locale === "en" ? "EN" : "ZH"}-${containerNo}`;
  const created = await context.request.post("/api/load-jobs", {
    data: {
      carrier: "PUBLIC-DEPLOY-09 E2E",
      containerId,
      destinationRegion: pallets[0]!.destinationCode,
      dockNo: "PD09-DOCK",
      lines: [...groups.values()].map((group) => ({
        containerDestinationId: group[0]!.containerDestinationId,
        containerId,
        containerNo,
        destinationCode: group[0]!.destinationCode,
        plannedPallets: group.length,
        sourceText: `${containerNo}-${group[0]!.destinationCode}-${group.length}P`,
      })),
      loadNo,
      scheduledDepartureAt: new Date(Date.now() + 3_600_000).toISOString(),
      truckNo: "PD09-TRUCK",
    },
    headers,
  });
  await expectStatus(created, 201);
  const loadJobId = ((await created.json()) as { id: string }).id;
  const started = await context.request.patch(`/api/load-jobs/${encodeURIComponent(loadJobId)}`, {
    data: {
      reason: "PUBLIC-DEPLOY-09 E2E starts the load job for scanning.",
      startedAt: new Date().toISOString(),
      status: "IN_PROGRESS",
    },
    headers,
  });
  await expectStatus(started, 200);
  return { containerId, containerNo, importId, loadJobId, loadNo, pallets };
}

async function newEdgeContext(
  browser: Browser,
  locale: Locale,
  permissions: string[] = [],
): Promise<BrowserContext> {
  const context = await browser.newContext({
    baseURL: publicUrl,
    ignoreHTTPSErrors: true,
    permissions,
    viewport: { width: 390, height: 844 },
  });
  const url = new URL(publicUrl).origin;
  await context.addCookies([
    { name: "bestar_locale", sameSite: "Lax", url, value: locale },
    { httpOnly: true, name: accessCookie, sameSite: "Lax", secure: true, url, value: "emulated-valid" },
  ]);
  return context;
}

async function expireAccess(context: BrowserContext, mode: "expired" | "missing"): Promise<void> {
  await context.clearCookies({ name: accessCookie });
  if (mode === "expired") {
    await context.addCookies([
      {
        httpOnly: true,
        name: accessCookie,
        sameSite: "Lax",
        secure: true,
        url: new URL(publicUrl).origin,
        value: "emulated-expired",
      },
    ]);
  }
}

async function openScanPage(page: Page, fixture: LocaleFixture, locale: Locale): Promise<void> {
  await page.goto(`/mobile/load-jobs/${fixture.loadJobId}/scan`, { waitUntil: "networkidle" });
  await expect(page.locator("html")).toHaveAttribute("lang", locale);
  await expect(page.getByRole("heading", { exact: true, name: fixture.loadNo })).toBeVisible({ timeout: 20_000 });
}

async function submitScan(page: Page, text: (typeof copy)[Locale], payload: string): Promise<void> {
  const input = page.getByLabel(text.scanInput);
  await input.fill(payload);
  await page.getByRole("button", { name: text.submit }).click();
}

async function expectEdgeAuthQueued(
  page: Page,
  text: (typeof copy)[Locale],
  other: (typeof copy)[Locale],
  pending: number,
): Promise<void> {
  await expect(page.getByText(text.edgeQueuedTitle, { exact: true })).toBeVisible({ timeout: 20_000 });
  await expect(page.getByRole("button", { name: text.signInAgain }).first()).toBeVisible();
  await expect(page.getByText(text.networkMessage, { exact: true })).toHaveCount(0);
  await expect(page.getByText(other.edgeQueuedTitle, { exact: true })).toHaveCount(0);
  const queue = await readBrowserQueue(page);
  expect(queue.filter((item) => item.syncStatus !== "synced")).toHaveLength(pending);
  await expectSingleLanguage(page, other);
}

async function signInAgainAndReturn(page: Page, fixture: LocaleFixture, text: (typeof copy)[Locale]): Promise<void> {
  const scanUrl = `${publicUrl}/mobile/load-jobs/${fixture.loadJobId}/scan`;
  await page.getByRole("button", { name: text.signInAgain }).first().click();
  await page.waitForURL(scanUrl, { timeout: 30_000 });
  await expect(page.getByRole("heading", { exact: true, name: fixture.loadNo })).toBeVisible({ timeout: 20_000 });
  await expect(page.getByText(text.edgeBannerTitle, { exact: true })).toHaveCount(0);
}

async function expectQueueCounts(
  page: Page,
  locale: Locale,
  expected: { pending?: number; synced?: number },
): Promise<void> {
  void locale;
  await expect
    .poll(async () => {
      const queue = await readBrowserQueue(page);
      const actual: { pending?: number; synced?: number } = {};
      if (expected.pending !== undefined) {
        actual.pending = queue.filter((item) => item.syncStatus !== "synced").length;
      }
      if (expected.synced !== undefined) {
        actual.synced = queue.filter((item) => item.syncStatus === "synced").length;
      }
      return actual;
    }, { timeout: 30_000 })
    .toEqual(expected);
}

async function readBrowserQueue(page: Page): Promise<Array<{ qrPayload: string; syncStatus: string; lastError: string | null }>> {
  return page.evaluate(() => {
    const raw = window.localStorage.getItem("bestar.mobile.offlineScanQueue.v1");
    return raw ? (JSON.parse(raw) as Array<{ qrPayload: string; syncStatus: string; lastError: string | null }>) : [];
  });
}

async function loadedPalletIds(observer: BrowserContext, fixture: LocaleFixture): Promise<string[]> {
  const response = await observer.request.get(
    `/api/load-jobs/${encodeURIComponent(fixture.loadJobId)}/loaded-pallets`,
  );
  await expectStatus(response, 200);
  return ((await response.json()) as { items: Array<{ id: string }> }).items.map((item) => item.id);
}

async function expectLoadedOnce(
  observer: BrowserContext,
  fixture: LocaleFixture,
  pallets: PalletFixture[],
): Promise<void> {
  await expect
    .poll(async () => (await loadedPalletIds(observer, fixture)).slice().sort(), { timeout: 20_000 })
    .toEqual(pallets.map((pallet) => pallet.id).sort());
  const loadJob = await observer.request.get(`/api/load-jobs/${encodeURIComponent(fixture.loadJobId)}`);
  await expectStatus(loadJob, 200);
  const body = (await loadJob.json()) as { progress?: { loadedPallets: number } };
  if (body.progress) {
    expect(body.progress.loadedPallets).toBe(pallets.length);
  }
}

async function expectSingleLanguage(page: Page, other: (typeof copy)[Locale]): Promise<void> {
  const body = await page.locator("body").innerText();
  for (const phrase of [other.edgeBannerTitle, other.edgeQueuedTitle, other.edgeSyncTitle, other.signInAgain, other.submit, other.sync]) {
    expect(body.includes(phrase), `other-language phrase "${phrase}" is visible`).toBe(false);
  }
  for (const pattern of infrastructureLeaks) {
    expect(pattern.test(body), `infrastructure detail ${pattern} is visible`).toBe(false);
  }
}

async function apiLogin(context: BrowserContext): Promise<void> {
  // Every context logs in through the same emulated client IP; honour the
  // product's login rate limit instead of bypassing it.
  for (let attempt = 1; ; attempt += 1) {
    const response = await context.request.post("/api/auth/login", {
      data: { email, password },
      headers: { Origin: publicUrl },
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

async function mutationHeaders(context: BrowserContext): Promise<Record<string, string>> {
  const csrf = (await context.cookies()).find((cookie) => cookie.name === "bestar_csrf")?.value;
  expect(csrf, "bestar_csrf cookie").toBeTruthy();
  return { Origin: publicUrl, "X-CSRF-Token": csrf! };
}

function collectErrors(page: Page): string[] {
  const errors: string[] = [];
  page.on("console", (message) => {
    // Expected browser noise from the deliberately expired Access session:
    // the 401 from the edge, the blocked cross-origin login redirect and the
    // deliberately aborted network request.
    if (
      message.type() === "error" &&
      !/401 \(Unauthorized\)|Failed to load resource|ERR_INTERNET_DISCONNECTED|ERR_FAILED/.test(message.text())
    ) {
      errors.push(message.text());
    }
  });
  page.on("pageerror", (error) => errors.push(error.message));
  return errors;
}

async function readFixture(): Promise<Fixture> {
  return JSON.parse(await readFile(fixtureFile, "utf8")) as Fixture;
}

async function expectStatus(response: APIResponse, expected: number): Promise<void> {
  if (response.status() !== expected) {
    throw new Error(`Expected ${expected} from ${response.url()}, got ${response.status()}: ${(await response.text()).slice(0, 500)}`);
  }
}

function requiredEnv(name: string): string {
  const value = process.env[name];
  if (!value) throw new Error(`${name} is required; run scripts/run-public-deploy-09-access-emulator.sh`);
  return value;
}
