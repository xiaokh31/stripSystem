import {
  expect,
  test,
  type APIRequestContext,
  type Locator,
  type Page,
} from "@playwright/test";
import {
  authHeaders,
  E2E_BASE_URL,
  ensureTestUser,
  expectNoPageError,
  loginThroughApi,
  loginWithCredentials,
} from "./helpers";

const officeSettingsUser = {
  email: "e2e-dashboard-office@bestarcca.com",
  name: "E2E Dashboard Office",
  password: "Bestar-E2E-Dashboard-Office-123!",
  roleCodes: ["OFFICE"],
} as const;

// WEB-OPS-13: only the four settings the backend reads at runtime are
// editable; every other setting shows the value the system uses, read-only.
const EDITABLE_LABELS = [
  /Pallet length m/,
  /Pallet width m/,
  /Ocean container unloading wage CAD/,
  /US-to-Canada transfer unloading wage CAD/,
] as const;

const READ_ONLY_FIELDS = [
  { label: "Site name", reason: "SYSTEM_FIXED" },
  { label: "Delivery phase", reason: "SYSTEM_FIXED" },
  { label: "Operational time zone", reason: "DEPLOYMENT_CONFIG" },
  { label: "Duplicate import policy", reason: "SYSTEM_FIXED" },
  { label: "Manual correction policy", reason: "SYSTEM_FIXED" },
  { label: "Inventory source", reason: "SYSTEM_FIXED" },
  { label: "Report template", reason: "SYSTEM_FIXED" },
  { label: "Label width mm", reason: "SYSTEM_FIXED" },
  { label: "Label height mm", reason: "SYSTEM_FIXED" },
  { label: "QR target size mm", reason: "SYSTEM_FIXED" },
  { label: "Runtime mode", reason: "SYSTEM_FIXED" },
  { label: "Backup policy", reason: "SYSTEM_FIXED" },
  { label: "Storage policy", reason: "SYSTEM_FIXED" },
] as const;

const READ_ONLY_REASON_TEXT = {
  en: {
    DEPLOYMENT_CONFIG:
      "Set by the deployment configuration. To change it, change the deployment configuration and restart the services.",
    SYSTEM_FIXED: "Fixed by the system. It cannot be changed here.",
  },
  "zh-CN": {
    DEPLOYMENT_CONFIG: "由部署配置决定。要修改，需要修改部署配置并重启服务。",
    SYSTEM_FIXED: "由系统固定，不能在这里修改。",
  },
} as const;

const EDITABLE_KEYS = [
  "palletLengthM",
  "palletWidthM",
  "unloadingWageOceanContainerRateCad",
  "unloadingWageUsToCanadaTransferRateCad",
] as const;

test("admin edits only effective settings; the rest are read-only with a reason", async ({
  page,
  request,
}) => {
  const accessToken = await loginThroughApi(page, request);
  const headers = authHeaders(accessToken);
  // Restore exactly what this run found, never hard-coded defaults.
  const originalSettings = await editableSettings(request, headers);
  await page.goto("/settings");

  await expect(
    page.getByRole("heading", {
      exact: true,
      level: 1,
      name: "Operational settings",
    }),
  ).toBeVisible();
  await expect(
    page.getByRole("heading", { name: "Editable operational settings" }),
  ).toBeVisible();
  await expect(page.getByRole("button", { name: "Save settings" })).toBeEnabled();

  for (const label of EDITABLE_LABELS) {
    await expect(page.getByLabel(label)).toBeEnabled();
    await expect(settingField(page, label)).toContainText("Default:");
  }
  for (const field of READ_ONLY_FIELDS) {
    const control = page.getByLabel(new RegExp(field.label));
    await expect(control, field.label).toBeDisabled();
    const container = settingField(page, new RegExp(field.label));
    await expect(container.getByTestId("setting-read-only-reason")).toHaveText(
      READ_ONLY_REASON_TEXT.en[field.reason],
    );
    await expect(container.getByTestId("setting-read-only-reason")).toHaveAttribute(
      "data-read-only-reason",
      field.reason,
    );
    await expect(container, field.label).not.toContainText("Default:");
  }
  await expect(page.getByLabel(/Report template/)).toHaveValue(
    "Company Excel template",
  );
  await expect(page.getByLabel(/Delivery phase/)).toHaveValue("Production");
  await expect(page.getByLabel(/Operational time zone/)).toHaveValue(
    "Calgary / Edmonton",
  );
  await expect(page.getByLabel(/QR target size mm/)).toHaveValue("25");
  // API and web use the same time zone locally, so no warning is shown.
  await expect(page.getByTestId("time-zone-mismatch-warning")).toHaveCount(0);

  const oceanRate = originalSettings.unloadingWageOceanContainerRateCad === "321"
    ? "322"
    : "321";
  try {
    await page.getByLabel(/Ocean container unloading wage CAD/).fill(oceanRate);
    await page.getByTestId("pallet-length-input").fill("1.1");
    await page.getByTestId("pallet-width-input").fill("1.2");
    await page.getByRole("button", { name: "Save settings" }).click();

    await expect(page.getByText(/Operational settings saved/)).toBeVisible();
    await expect(page.getByTestId("pallet-low-height-capacity")).toHaveText(
      "2.244 CBM",
    );
    await expect(page.getByTestId("pallet-other-height-capacity")).toHaveText(
      "2.904 CBM",
    );
    await page.reload();

    await expect(page.getByLabel(/Ocean container unloading wage CAD/)).toHaveValue(
      oceanRate,
    );
    await expect(page.getByTestId("pallet-length-input")).toHaveValue("1.1");
    await expect(page.getByTestId("pallet-width-input")).toHaveValue("1.2");
    await expect(page.getByTestId("pallet-low-height-capacity")).toHaveText(
      "2.244 CBM",
    );
    await expect(page.getByTestId("pallet-other-height-capacity")).toHaveText(
      "2.904 CBM",
    );
    await expect(page.getByLabel(/Delivery phase/)).toHaveValue("Production");
    await expectNoPageError(page);

    // Read-only text values are system copy: they follow the language.
    await page.context().addCookies([browserCookie("bestar_locale", "zh-CN")]);
    await page.reload();
    await expect(page.locator("html")).toHaveAttribute("lang", "zh-CN");
    await expect(page.getByLabel(/报告模板/)).toHaveValue("公司 Excel 模板");
    await expect(page.getByLabel(/站点名称/)).toHaveValue("Bestar 仓库办公室");
    await expect(page.getByLabel(/备份策略/)).toHaveValue(
      "数据库结构迁移前执行每日 PostgreSQL 备份。",
    );
    await expect(page.getByLabel(/交付阶段/)).toHaveValue("生产环境");
    await expect(page.getByLabel(/运营时区/)).toHaveValue("卡尔加里 / 埃德蒙顿");
    await expect(page.getByLabel(/运营时区/)).toBeDisabled();
    await expect(
      settingField(page, /运营时区/).getByTestId("setting-read-only-reason"),
    ).toHaveText(READ_ONLY_REASON_TEXT["zh-CN"].DEPLOYMENT_CONFIG);
    await expect(
      settingField(page, /站点名称/).getByTestId("setting-read-only-reason"),
    ).toHaveText(READ_ONLY_REASON_TEXT["zh-CN"].SYSTEM_FIXED);
    const main = page.locator("main");
    for (const english of [
      "Fixed by the system",
      "deployment configuration",
      "Company Excel template",
      "Bestar Warehouse Office",
      "Default:",
    ]) {
      await expect(main).not.toContainText(english);
    }
    const englishControlValues = await main
      .locator("input, select, textarea")
      .evaluateAll((elements) =>
        elements
          .map((element) => (element as HTMLInputElement).value)
          .filter((value) =>
            /Company Excel template|Bestar Warehouse Office|Daily PostgreSQL|Persistent upload|Docker Compose full stack|Calgary/.test(
              value,
            ),
          ),
      );
    expect(englishControlValues).toEqual([]);
    await expect(page.getByTestId("time-zone-mismatch-warning")).toHaveCount(0);
    await expectNoPageError(page);
  } finally {
    const restored = await request.patch("/api/settings/operational", {
      data: { values: originalSettings },
      headers,
    });
    expect(restored.status()).toBe(200);
    expect(await editableSettings(request, headers)).toEqual(originalSettings);
  }
});

test("OFFICE can review pallet policy but cannot edit settings", async ({
  page,
  request,
}) => {
  const adminToken = await loginThroughApi(page, request);
  const officeUser = await ensureTestUser(request, adminToken, {
    ...officeSettingsUser,
    roleCodes: [...officeSettingsUser.roleCodes],
  });
  await loginWithCredentials(page, request, officeUser);
  await page.goto("/settings");

  await expect(page.getByTestId("pallet-calculation-section")).toBeVisible();
  await expect(
    page.getByText(
      "You can view operational settings, but your role cannot edit them.",
    ),
  ).toBeVisible();
  await expect(page.getByTestId("pallet-length-input")).toBeDisabled();
  await expect(page.getByTestId("pallet-width-input")).toBeDisabled();
  await expect(page.getByLabel(/Ocean container unloading wage CAD/)).toBeDisabled();
  await expect(page.getByLabel(/Site name/)).toBeDisabled();
  await expect(page.getByRole("button", { name: "Save settings" })).toBeDisabled();
  await expectNoPageError(page);
});

test("pallet settings remain single-language, themed, and unclipped across viewports", async ({
  page,
  request,
}) => {
  test.setTimeout(120_000);
  await loginThroughApi(page, request);

  for (const locale of ["en", "zh-CN"] as const) {
    for (const theme of ["light", "dark"] as const) {
      await page.context().addCookies([
        browserCookie("bestar_locale", locale),
        browserCookie("bestar_theme", theme),
      ]);

      for (const viewport of [
        { height: 844, width: 390 },
        { height: 1024, width: 768 },
        { height: 768, width: 1366 },
        { height: 1080, width: 1920 },
      ]) {
        await page.setViewportSize(viewport);
        await page.goto("/settings", { waitUntil: "domcontentloaded" });
        await expect(page.locator("html")).toHaveAttribute("lang", locale);
        await expect(page.locator("html")).toHaveAttribute("data-theme", theme);

        const section = page.getByTestId("pallet-calculation-section");
        const expectedTitle = locale === "zh-CN" ? "托盘计算" : "Pallet calculation";
        const otherTitle = locale === "zh-CN" ? "Pallet calculation" : "托盘计算";
        await expect(section.getByRole("heading", { name: expectedTitle })).toBeVisible();
        await expect(section).not.toContainText(otherTitle);
        await expect(page.getByTestId("pallet-length-input")).toBeVisible();
        await expect(page.getByTestId("pallet-width-input")).toBeVisible();
        await expect(page.getByTestId("pallet-low-height-capacity")).toBeVisible();
        await expect(page.getByTestId("pallet-other-height-capacity")).toBeVisible();

        const valuesBeforeRefresh = await palletValues(page);
        await page.reload({ waitUntil: "domcontentloaded" });
        await expect(page.locator("html")).toHaveAttribute("lang", locale);
        await expect(page.locator("html")).toHaveAttribute("data-theme", theme);
        expect(await palletValues(page)).toEqual(valuesBeforeRefresh);
        await assertPalletSettingsGeometry(page, viewport.width);
        await assertPalletSettingsContrast(page);
        await page.screenshot({
          fullPage: true,
          path: `test-results/unload-pallet-08-settings-${locale}-${theme}-${viewport.width}x${viewport.height}.png`,
        });
        await expectNoPageError(page);
      }
    }
  }
});

/** The wrapper of one setting: its label, control, reason or default line. */
function settingField(page: Page, label: RegExp): Locator {
  return page
    .locator("label")
    .filter({ has: page.locator("span.font-semibold", { hasText: label }) });
}

async function editableSettings(
  request: APIRequestContext,
  headers: Record<string, string>,
): Promise<Record<(typeof EDITABLE_KEYS)[number], string>> {
  const response = await request.get("/api/settings/operational", { headers });
  expect(response.status()).toBe(200);
  const body = (await response.json()) as {
    fields: Array<{ editable: boolean; key: string; value: string }>;
  };
  expect(
    body.fields
      .filter((field) => field.editable)
      .map((field) => field.key)
      .sort(),
  ).toEqual([...EDITABLE_KEYS]);
  const value = (key: (typeof EDITABLE_KEYS)[number]) => {
    const field = body.fields.find((item) => item.key === key);
    if (!field) throw new Error(`Operational setting ${key} was not found.`);
    return field.value;
  };
  return {
    palletLengthM: value("palletLengthM"),
    palletWidthM: value("palletWidthM"),
    unloadingWageOceanContainerRateCad: value("unloadingWageOceanContainerRateCad"),
    unloadingWageUsToCanadaTransferRateCad: value(
      "unloadingWageUsToCanadaTransferRateCad",
    ),
  };
}

async function palletValues(page: Page): Promise<Record<string, string>> {
  return {
    length: await page.getByTestId("pallet-length-input").inputValue(),
    lowCapacity: await page.getByTestId("pallet-low-height-capacity").innerText(),
    otherCapacity: await page.getByTestId("pallet-other-height-capacity").innerText(),
    width: await page.getByTestId("pallet-width-input").inputValue(),
  };
}

async function assertPalletSettingsContrast(page: Page): Promise<void> {
  const colors = await page
    .getByTestId("pallet-calculation-section")
    .evaluate((section) => ({
      background: getComputedStyle(section).backgroundColor,
      foreground: getComputedStyle(section.querySelector("h3")!).color,
    }));
  expect(
    contrastRatio(colors.foreground, colors.background),
    `pallet settings text contrast for ${colors.foreground} on ${colors.background}`,
  ).toBeGreaterThanOrEqual(4.5);
}

function contrastRatio(foreground: string, background: string): number {
  const foregroundLuminance = relativeLuminance(rgbChannels(foreground));
  const backgroundLuminance = relativeLuminance(rgbChannels(background));
  const lighter = Math.max(foregroundLuminance, backgroundLuminance);
  const darker = Math.min(foregroundLuminance, backgroundLuminance);
  return (lighter + 0.05) / (darker + 0.05);
}

function rgbChannels(value: string): [number, number, number] {
  const channels = value.match(/[\d.]+/g)?.slice(0, 3).map(Number);
  if (!channels || channels.length !== 3) {
    throw new Error(`Unsupported computed color: ${value}`);
  }
  return channels as [number, number, number];
}

function relativeLuminance(channels: [number, number, number]): number {
  const [red, green, blue] = channels.map((channel) => {
    const normalized = channel / 255;
    return normalized <= 0.03928
      ? normalized / 12.92
      : ((normalized + 0.055) / 1.055) ** 2.4;
  });
  return red * 0.2126 + green * 0.7152 + blue * 0.0722;
}

async function assertPalletSettingsGeometry(
  page: Page,
  viewportWidth: number,
): Promise<void> {
  const pageOverflows = await page.evaluate(
    () => document.documentElement.scrollWidth > document.documentElement.clientWidth + 1,
  );
  expect(pageOverflows, `${viewportWidth}px page should not overflow horizontally`).toBe(
    false,
  );

  const sectionMetrics = await page
    .getByTestId("pallet-calculation-section")
    .evaluate((element) => {
      const rect = element.getBoundingClientRect();
      return {
        clientWidth: element.clientWidth,
        left: rect.left,
        right: rect.right,
        scrollWidth: element.scrollWidth,
      };
    });
  expect(sectionMetrics.scrollWidth).toBeLessThanOrEqual(sectionMetrics.clientWidth + 1);
  expect(sectionMetrics.left).toBeGreaterThanOrEqual(0);
  expect(sectionMetrics.right).toBeLessThanOrEqual(viewportWidth + 1);

  const controlsFit = await page
    .getByTestId("pallet-dimension-control")
    .evaluateAll((elements) =>
      elements.every(
        (element) => element.scrollWidth <= element.clientWidth + 1,
      ),
    );
  expect(controlsFit, `${viewportWidth}px dimension controls should not clip`).toBe(true);
}

function browserCookie(name: string, value: string) {
  return {
    httpOnly: false,
    name,
    sameSite: "Lax" as const,
    secure: false,
    url: E2E_BASE_URL,
    value,
  };
}
