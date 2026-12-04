import { readFile, writeFile } from "node:fs/promises";
import { expect, test, type BrowserContext, type Page } from "@playwright/test";

// PUBLIC-DEPLOY-05: browser login, refresh and logout through the cloud
// single-host profile. The only ingress is a TLS edge emulator standing in for
// Cloudflare on the tunnel network, forwarding to the nginx public listener.
const publicUrl = required("PUBLIC_DEPLOY_05_PUBLIC_URL");
const email = required("E2E_ADMIN_EMAIL");
const password = required("E2E_ADMIN_PASSWORD");
const phase = process.env.PUBLIC_DEPLOY_05_PHASE ?? "browser";
const workloadRecord = "test-results/public-deploy-05-workload.json";
const fixturePath = "/workspace/samples/unloading-plans/Unloading Plan CSNU8877228.xlsx";

const copy = {
  en: { dashboard: "Operations dashboard", signIn: "Sign in", signOut: "Sign out" },
  "zh-CN": { dashboard: "运营中控台", signIn: "登录", signOut: "退出登录" },
} as const;

// Infrastructure details that must never reach the business UI.
const infrastructureLeaks = [
  /bestar_[a-z_]+_cloud/i,
  /bestar-cloud/i,
  /BESTAR_DATA_ROOT/,
  /\/workspace\//,
  /\/var\/lib\/postgresql/,
  /\bOCI\b/,
  /\bocid1\./i,
  /\b10\.250\.50\.\d+\b/,
  /\bnginx\b/i,
  /\bdocker\b/i,
  /public-edge-emulator/i,
];

for (const locale of ["en", "zh-CN"] as const) {
  test(`cloud profile browser login, refresh and logout stay single-language (${locale})`, async ({ browser }) => {
    test.skip(phase !== "browser", "browser phase only");
    test.setTimeout(120_000);
    const other = locale === "en" ? copy["zh-CN"] : copy.en;
    const text = copy[locale];
    const context = await browser.newContext({
      baseURL: publicUrl,
      ignoreHTTPSErrors: true,
      viewport: { height: 768, width: 1366 },
    });
    try {
      await context.addCookies([
        { name: "bestar_locale", sameSite: "Lax", url: publicUrl, value: locale },
      ]);
      const page = await context.newPage();
      const errors = collectErrors(page);

      await page.goto("/login");
      await expect(page.locator("html")).toHaveAttribute("lang", locale);
      await expect(page.getByRole("heading", { name: text.signIn })).toBeVisible();
      await expectSingleLanguage(page, other);

      await page.locator('input[type="email"]').fill(email);
      await page.locator('input[type="password"]').fill(password);
      const loginResponse = page.waitForResponse((response) =>
        response.url().endsWith("/api/auth/login"),
      );
      await page.getByRole("button", { name: text.signIn, exact: true }).click();
      expect((await loginResponse).status()).toBe(201);
      await expect(page).toHaveURL(`${publicUrl}/`);
      await expect(page.getByRole("heading", { name: text.dashboard })).toBeVisible();
      expectSecureCookies(await context.cookies());
      await expectSingleLanguage(page, other);

      // Browser refresh: the short-lived access cookie is gone, the page reload
      // must silently renew the session through the refresh cookie.
      const refreshBefore = cookieValue(await context.cookies(), "bestar_refresh");
      await context.clearCookies({ name: "bestar_access" });
      await page.reload();
      await expect(page).toHaveURL(`${publicUrl}/`);
      await expect(page.getByRole("heading", { name: text.dashboard })).toBeVisible();
      expect(cookieValue(await context.cookies(), "bestar_refresh")).not.toBe(refreshBefore);
      await expectSingleLanguage(page, other);

      await page.getByRole("button", { name: text.signOut }).click();
      await expect(page).toHaveURL(/\/login/);
      await expect(page.locator("html")).toHaveAttribute("lang", locale);
      expect((await context.request.get("/api/auth/me")).status()).toBe(401);
      expect(errors).toEqual([]);
    } finally {
      await context.close();
    }
  });
}

test("cloud profile ignores a client-supplied LAN ingress claim", async ({ playwright }) => {
  test.skip(phase !== "browser", "browser phase only");
  const api = await playwright.request.newContext({ ignoreHTTPSErrors: true });
  try {
    // nginx overwrites X-Bestar-Browser-Ingress with "public", so a LAN-style
    // HTTP origin is rejected as cross-origin rather than accepted as LAN.
    const spoofed = await api.post(`${publicUrl}/api/auth/login`, {
      data: { email, password },
      headers: {
        Origin: "http://192.168.20.15",
        "X-Bestar-Browser-Ingress": "lan",
        "X-Forwarded-Proto": "http",
      },
    });
    expect(spoofed.status()).toBe(403);
    expect(await spoofed.json()).toMatchObject({ code: "CSRF_ORIGIN_REJECTED" });

    const health = await api.get(`${publicUrl}/api/health`);
    expect(health.status()).toBe(200);
    expect(health.headers()["strict-transport-security"]).toContain("max-age=31536000");
    expect(health.headers()["cache-control"]).toBe("no-store");
  } finally {
    await api.dispose();
  }
});

// Real fixture workload: upload, parse, Excel report and label PDF through the
// public ingress. It writes the original file and both generated documents
// into storage/, which the runner then finds under BESTAR_DATA_ROOT.
test("cloud profile stores uploads and generated documents (workload)", async ({ browser }) => {
  test.skip(phase !== "workload", "workload phase only");
  test.setTimeout(300_000);
  const context = await browser.newContext({ baseURL: publicUrl, ignoreHTTPSErrors: true });
  try {
    await apiLogin(context);
    const headers = await mutationHeaders(context);
    const fixture = await readFile(fixturePath);
    const unique = Buffer.concat([fixture, Buffer.from(`PUBLIC-DEPLOY-05-${Date.now()}`)]);
    const uploaded = await context.request.post("/api/imports", {
      headers,
      multipart: {
        file: {
          buffer: unique,
          mimeType: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
          name: "public-deploy-05-cloud.xlsx",
        },
      },
    });
    expect(uploaded.status()).toBe(201);
    const importId = ((await uploaded.json()) as { id: string }).id;
    const parsed = await context.request.post(`/api/imports/${importId}/parse`, { headers });
    expect(parsed.status()).toBe(201);
    const containerId = ((await parsed.json()) as { containers: Array<{ id: string }> }).containers[0].id;
    const report = await context.request.post(`/api/containers/${containerId}/generate-report`, {
      headers,
      timeout: 120_000,
    });
    expect(report.status()).toBe(201);
    const reportFileId = ((await report.json()) as { generatedFile: { id: string } }).generatedFile.id;
    const labels = await context.request.post(`/api/containers/${containerId}/generate-labels`, {
      headers,
      timeout: 120_000,
    });
    expect(labels.status()).toBe(201);
    const download = await context.request.get(
      `/api/containers/${containerId}/files/${reportFileId}/download`,
    );
    expect(download.status()).toBe(200);
    const reportBytes = (await download.body()).byteLength;
    expect(reportBytes).toBeGreaterThan(1_000);
    await writeFile(
      workloadRecord,
      JSON.stringify({ containerId, importId, reportBytes, reportFileId }),
    );
  } finally {
    await context.close();
  }
});

test("cloud profile keeps documents after down and up (persistence)", async ({ browser }) => {
  test.skip(phase !== "persistence", "persistence phase only");
  const record = JSON.parse(await readFile(workloadRecord, "utf8")) as {
    containerId: string;
    importId: string;
    reportBytes: number;
    reportFileId: string;
  };
  const context = await browser.newContext({ baseURL: publicUrl, ignoreHTTPSErrors: true });
  try {
    await apiLogin(context);
    const imported = await context.request.get(`/api/imports/${record.importId}`);
    expect(imported.status()).toBe(200);
    const download = await context.request.get(
      `/api/containers/${record.containerId}/files/${record.reportFileId}/download`,
    );
    expect(download.status()).toBe(200);
    expect((await download.body()).byteLength).toBe(record.reportBytes);
  } finally {
    await context.close();
  }
});

async function apiLogin(context: BrowserContext) {
  const response = await context.request.post("/api/auth/login", {
    data: { email, password },
    headers: { Origin: publicUrl },
  });
  expect(response.status()).toBe(201);
}

async function mutationHeaders(context: BrowserContext) {
  return { Origin: publicUrl, "X-CSRF-Token": cookieValue(await context.cookies(), "bestar_csrf") };
}

async function expectSingleLanguage(page: Page, other: (typeof copy)[keyof typeof copy]) {
  const body = await page.locator("body").innerText();
  for (const phrase of [other.dashboard, other.signIn, other.signOut]) {
    expect(body.includes(phrase), `other-language phrase "${phrase}" is visible`).toBe(false);
  }
  const html = await page.content();
  for (const pattern of infrastructureLeaks) {
    expect(pattern.test(body), `infrastructure detail ${pattern} is visible`).toBe(false);
    expect(pattern.test(html), `infrastructure detail ${pattern} is in the markup`).toBe(false);
  }
}

function collectErrors(page: Page): string[] {
  const errors: string[] = [];
  page.on("console", (message) => {
    // The deliberately expired access cookie produces one expected 401 probe.
    if (message.type() === "error" && !/401 \(Unauthorized\)/.test(message.text())) {
      errors.push(message.text());
    }
  });
  page.on("pageerror", (error) => errors.push(error.message));
  return errors;
}

function expectSecureCookies(cookies: Awaited<ReturnType<BrowserContext["cookies"]>>) {
  for (const name of ["bestar_access", "bestar_refresh", "bestar_csrf", "bestar_session"]) {
    expect(cookies.find((cookie) => cookie.name === name)).toMatchObject({
      sameSite: "Lax",
      secure: true,
    });
  }
}

function cookieValue(cookies: Awaited<ReturnType<BrowserContext["cookies"]>>, name: string): string {
  const value = cookies.find((cookie) => cookie.name === name)?.value;
  expect(value).toBeTruthy();
  return value!;
}

function required(name: string): string {
  const value = process.env[name]?.trim();
  if (!value) throw new Error(`${name} is required`);
  return value;
}
