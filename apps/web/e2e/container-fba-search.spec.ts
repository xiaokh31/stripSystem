import { spawnSync } from "node:child_process";
import { mkdir } from "node:fs/promises";
import path from "node:path";
import {
  expect,
  test,
  type APIRequestContext,
  type BrowserContext,
  type Page,
} from "@playwright/test";
import { authHeaders, E2E_BASE_URL, loginThroughApi } from "./helpers";

/**
 * WEB-OPS-10: the /containers search box also finds containers by FBA
 * Shipment ID. Synthetic boundary data with a unique run suffix (two
 * containers share one FBA, one has five FBA values); FBA rows are written
 * with psql because manual containers have no source lines. Everything the
 * run creates is removed in `finally`.
 */
const OUTPUT_DIR = "test-results/web-ops-10";
const viewports = [
  { height: 844, width: 390 },
  { height: 768, width: 1366 },
  { height: 1080, width: 1920 },
] as const;

type Locale = "en" | "zh-CN";

const copy = {
  en: {
    label: "Container or FBA number",
    more: "+2 more",
    noMatch: "No matching containers",
    prefix: "FBA No.",
    title: "Matched FBA number: ",
  },
  "zh-CN": {
    label: "柜号或 FBA 号",
    more: "另 2 个",
    noMatch: "没有匹配的柜子",
    prefix: "FBA 号",
    title: "命中的 FBA 号：",
  },
} as const;

interface Fixture {
  shared: string;
  tail: string;
  a: { containerId: string; containerNo: string };
  b: { containerId: string; containerNo: string };
  many: { containerId: string; containerNo: string };
}

test("container search finds containers by FBA Shipment ID in the suggestions and the list, in both locales", async ({
  page,
  request,
}, testInfo) => {
  test.setTimeout(600_000);
  await mkdir(path.resolve(OUTPUT_DIR), { recursive: true });
  const errors: string[] = [];
  page.on("console", (message) => {
    if (message.type() === "error") errors.push(message.text());
  });
  page.on("pageerror", (error) => errors.push(error.message));

  const token = await loginThroughApi(page, request);
  const suffix = `${Date.now().toString(36)}${testInfo.project.name.slice(0, 2)}`.toUpperCase();
  const attempted: string[] = [];
  try {
    const fixture = await createFixture(request, token, suffix, attempted);
    for (const locale of ["en", "zh-CN"] as const) {
      await setLocale(page.context(), locale);
      await verifySuggestions(page, fixture, locale);
      await verifyList(page, fixture, locale);
      await captureViewports(page, fixture, locale);
    }
    expect(errors, "WEB-OPS-10 console/page errors").toEqual([]);
  } finally {
    if (attempted.length > 0) cleanup(attempted);
  }
});

async function verifySuggestions(page: Page, fixture: Fixture, locale: Locale) {
  const text = copy[locale];
  await page.goto("/containers");
  const input = page.getByRole("combobox", { name: text.label });
  await expect(input).toHaveAttribute(
    "placeholder",
    locale === "en"
      ? "Enter a container number or FBA number"
      : "输入柜号或 FBA 号",
  );

  // Lower case with a space, as pasted from mail: the last 6 characters.
  const query = `${fixture.tail.slice(-6, -3).toLowerCase()} ${fixture.tail.slice(-3).toLowerCase()}`;
  await input.fill(query);
  const listbox = page.getByRole("listbox");
  await expect(listbox).toBeVisible();
  const options = listbox.getByRole("option");
  await expect(options).toHaveCount(3);
  for (const container of [fixture.a, fixture.b, fixture.many]) {
    const option = options.filter({ hasText: container.containerNo });
    await expect(option).toHaveCount(1);
    const detail = option.locator('[data-container-fba-match="true"]');
    await expect(detail).toContainText(text.prefix);
    await expect(detail.locator("strong").first()).toHaveText(
      fixture.tail.slice(-6),
    );
  }
  const manyDetail = options
    .filter({ hasText: fixture.many.containerNo })
    .locator('[data-container-fba-match="true"]');
  await expect(manyDetail).toContainText(text.more);
  await expect(manyDetail.locator("[title]").first()).toHaveAttribute(
    "title",
    `${text.title}FBA01${fixture.tail}`,
  );
  // One language at a time.
  const other = copy[locale === "en" ? "zh-CN" : "en"];
  await expect(listbox).not.toContainText(other.prefix);

  // Keyboard behaviour (WEB-OPS-06) is unchanged: arrows + Enter open detail.
  await input.press("ArrowDown");
  const activeId = await input.getAttribute("aria-activedescendant");
  expect(activeId).toBeTruthy();
  await expect(page.locator(`#${activeId}`)).toHaveAttribute(
    "aria-selected",
    "true",
  );
  const firstNo = (await options.first().locator("span").first().textContent())?.trim();
  await input.press("Enter");
  const first = [fixture.a, fixture.b, fixture.many].find(
    (container) => container.containerNo === firstNo,
  );
  expect(first).toBeDefined();
  await page.waitForURL(`**/containers/${first!.containerId}`);

  // Below 4 characters: number only, so the FBA tail finds none of ours.
  await page.goto("/containers");
  const shortInput = page.getByRole("combobox", { name: text.label });
  await shortInput.fill(fixture.tail.slice(-3));
  const shortResult = page.locator('[data-container-suggestion-popover="true"]');
  await expect(shortResult.getByRole("status").first()).not.toHaveText(
    /Loading|正在加载/,
  );
  for (const container of [fixture.a, fixture.b, fixture.many]) {
    await expect(shortResult).not.toContainText(container.containerNo);
  }
  await expect(shortResult.locator('[data-container-fba-match="true"]')).toHaveCount(0);
}

async function verifyList(page: Page, fixture: Fixture, locale: Locale) {
  const text = copy[locale];
  await page.goto(
    `/containers?containerNo=${encodeURIComponent(` ${fixture.shared.toLowerCase()} `)}`,
  );
  const rows = page.locator("tbody tr");
  await expect(rows).toHaveCount(2);
  for (const container of [fixture.a, fixture.b]) {
    const row = page.locator(`tr[data-record-id="${container.containerId}"]`);
    await expect(row).toHaveCount(1);
    await expect(row.locator('[data-container-fba-match="true"]')).toContainText(
      `${text.prefix}`,
    );
    await expect(row.locator("strong")).toHaveText(fixture.shared);
  }
  // The search box keeps the URL value (WEB-OPS-07 state).
  await expect(page.getByRole("combobox", { name: text.label })).toHaveValue(
    ` ${fixture.shared.toLowerCase()} `.trim(),
  );

  await page.goto(`/containers?containerNo=${encodeURIComponent(fixture.tail)}`);
  const manyRow = page.locator(
    `tr[data-record-id="${fixture.many.containerId}"]`,
  );
  await expect(manyRow).toContainText(text.more);

  await page.goto(`/containers?containerNo=NOFBA${fixture.tail}`);
  await expect(page.getByText(text.noMatch)).toBeVisible();
}

async function captureViewports(page: Page, fixture: Fixture, locale: Locale) {
  for (const viewport of viewports) {
    await page.setViewportSize(viewport);
    await page.goto(`/containers?containerNo=${encodeURIComponent(fixture.tail)}`);
    await expect(page.locator("tbody tr")).toHaveCount(3);
    const input = page.getByRole("combobox", { name: copy[locale].label });
    // The box already holds the URL value; retype so suggestions open.
    await input.fill("");
    await input.fill(fixture.tail);
    await expect(page.getByRole("listbox").getByRole("option")).toHaveCount(3);
    const overflow = await page.evaluate(() => ({
      document:
        document.documentElement.scrollWidth -
        document.documentElement.clientWidth,
      popover: Array.from(
        document.querySelectorAll('[data-container-suggestion-popover="true"]'),
      ).map((element) => element.scrollWidth - element.clientWidth),
    }));
    expect(overflow.document, `${locale} ${viewport.width} page overflow`).toBeLessThanOrEqual(0);
    expect(
      overflow.popover.every((value) => value <= 0),
      `${locale} ${viewport.width} popover overflow`,
    ).toBe(true);
    await page.screenshot({
      fullPage: true,
      path: path.resolve(
        OUTPUT_DIR,
        `containers-fba-${locale}-${viewport.width}.png`,
      ),
    });
  }
  await page.setViewportSize({ height: 768, width: 1366 });
}

async function createFixture(
  request: APIRequestContext,
  token: string,
  suffix: string,
  attempted: string[],
): Promise<Fixture> {
  // Letters only: the tail never matches a container number by accident.
  const alphabet = "GHJKMNPQRSTVXYZ";
  const tail = Array.from(
    { length: 8 },
    () => alphabet[Math.floor(Math.random() * alphabet.length)],
  ).join("");
  const shared = `FBA19${tail}`;
  const created: Record<string, { containerId: string; containerNo: string }> =
    {};
  for (const key of ["a", "b", "many"] as const) {
    const containerNo = `W10${key.toUpperCase()}${suffix}`;
    attempted.push(containerNo);
    const response = await request.post("/api/containers/manual", {
      data: {
        company: "Bestar WEB-OPS-10 E2E",
        containerNo,
        correctionNote: `WEB-OPS-10 ${suffix} isolated fixture`,
        destinations: [
          {
            cartons: 1,
            destinationCode: "YEG1",
            destinationType: "WAREHOUSE",
            pallets: 1,
            volume: 1,
          },
        ],
        dockNo: "E2E",
        reason: "WEB-OPS-10 isolated browser fixture",
      },
      headers: authHeaders(token),
    });
    expect(response.status()).toBe(201);
    const body = (await response.json()) as {
      container: { containerNo: string; id: string };
    };
    created[key] = {
      containerId: body.container.id,
      containerNo: body.container.containerNo,
    };
  }
  const lines: Array<[string, string]> = [
    [created.a!.containerId, shared],
    [created.a!.containerId, shared],
    [created.b!.containerId, shared],
    ...["01", "02", "03", "04", "05"].map(
      (prefix) =>
        [created.many!.containerId, `FBA${prefix}${tail}`] as [string, string],
    ),
  ];
  runSql(
    `
BEGIN;
${lines
  .map(
    (_, index) => `INSERT INTO container_lines (id, container_id, line_no, raw_json, fba_shipment_id, created_at, updated_at)
VALUES (:'line_id_${index}', :'container_${index}', ${9000 + index}, '{"synthetic":"WEB-OPS-10"}'::jsonb, :'fba_${index}', now(), now());`,
  )
  .join("\n")}
COMMIT;
`,
    lines.flatMap(([containerId, fba], index) => [
      "-v",
      `line_id_${index}=web-ops-10-${suffix.toLowerCase()}-${index}`,
      "-v",
      `container_${index}=${containerId}`,
      "-v",
      `fba_${index}=${fba}`,
    ]),
  );
  return {
    a: created.a!,
    b: created.b!,
    many: created.many!,
    shared,
    tail,
  };
}

function cleanup(containerNumbers: string[]) {
  runSql(
    String.raw`
BEGIN;
CREATE TEMP TABLE web_ops_10_cleanup_ids AS
SELECT id FROM containers WHERE container_no = ANY(ARRAY[${containerNumbers
      .map((_, index) => `:'container_no_${index}'`)
      .join(",")}]::text[]);
DELETE FROM correction_feedback
 WHERE container_id IN (SELECT id FROM web_ops_10_cleanup_ids)
    OR container_destination_id IN (
      SELECT id FROM container_destinations
      WHERE container_id IN (SELECT id FROM web_ops_10_cleanup_ids)
    );
DELETE FROM pallet_events WHERE pallet_id IN (
  SELECT p.id FROM pallets p JOIN container_destinations d ON d.id = p.container_destination_id
  WHERE d.container_id IN (SELECT id FROM web_ops_10_cleanup_ids)
);
DELETE FROM pallets WHERE container_destination_id IN (
  SELECT id FROM container_destinations
  WHERE container_id IN (SELECT id FROM web_ops_10_cleanup_ids)
);
DELETE FROM container_lines WHERE container_id IN (SELECT id FROM web_ops_10_cleanup_ids);
DELETE FROM container_destinations WHERE container_id IN (SELECT id FROM web_ops_10_cleanup_ids);
DELETE FROM containers WHERE id IN (SELECT id FROM web_ops_10_cleanup_ids);
COMMIT;
`,
    containerNumbers.flatMap((containerNo, index) => [
      "-v",
      `container_no_${index}=${containerNo}`,
    ]),
  );
}

function runSql(sql: string, variables: string[]) {
  const result = spawnSync(
    "psql",
    [
      "-h",
      requiredEnv("POSTGRES_HOST"),
      "-U",
      requiredEnv("POSTGRES_USER"),
      "-d",
      requiredEnv("POSTGRES_DB"),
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
}

async function setLocale(context: BrowserContext, locale: Locale) {
  const url = new URL(E2E_BASE_URL).origin;
  await context.addCookies([
    { name: "bestar_locale", sameSite: "Lax", url, value: locale },
    { name: "bestar_theme", sameSite: "Lax", url, value: "light" },
  ]);
}

function requiredEnv(name: string): string {
  const value = process.env[name]?.trim();
  if (!value) throw new Error(`${name} is required for WEB-OPS-10 fixtures.`);
  return value;
}
