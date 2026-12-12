import { spawnSync } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import { mkdir } from "node:fs/promises";
import path from "node:path";
import { expect, test, type BrowserContext, type Page } from "@playwright/test";
import { E2E_ADMIN_EMAIL, E2E_BASE_URL, expectNoPageError, loginThroughApi } from "./helpers";

// WEB-OPS-12: back links on detail pages. Run alone (login limit 10/60 s).
// All rows are synthetic navigation fixtures with a per-run prefix, inserted by
// SQL and removed in afterAll. They are not business input.
const OUTPUT_DIR = "test-results/web-ops-12";
const run = randomUUID().replaceAll("-", "").slice(0, 10);
const prefix = `wo12${run}`;
const PREFIX = prefix.toUpperCase();
const importId = `${prefix}imp`;
const containerId = `${prefix}con`;
const profileId = `${prefix}pro`;
const podId = `${prefix}pod01`;
const POD_COUNT = 27;

type Locale = "en" | "zh-CN";
type Theme = "dark" | "light";

const copy = {
  en: {
    containers: "Back to containers",
    importDetail: "Import detail",
    imports: "Back to imports",
    podDetail: "Back to POD detail",
    pods: "Back to POD list",
    profile: "Back to profile detail",
    profiles: "Back to profiles",
  },
  "zh-CN": {
    containers: "返回柜子列表",
    importDetail: "导入详情",
    imports: "返回导入列表",
    podDetail: "返回 POD 详情",
    pods: "返回 POD 列表",
    profile: "返回模板详情",
    profiles: "返回模板列表",
  },
} as const;

test.describe.configure({ mode: "serial" });
test.beforeAll(() => seed());
test.afterAll(() => cleanup());

test("import list filter is restored by the back link", async ({ page, request }) => {
  await loginThroughApi(page, request);
  await present(page.context(), "en", "light");
  await page.goto("/imports?importStatus=FAILED&parseStatus=ERROR");
  await page.locator(`tr[data-record-id="${importId}"]`)
    .getByRole("link", { name: "Open" }).click();
  await expect(page).toHaveURL(new RegExp(`/imports/${importId}`));
  await back(page, copy.en.imports).click();
  await expect(page).toHaveURL(/\/imports\?importStatus=FAILED&parseStatus=ERROR$/);
  await expect(page.locator(`tr[data-record-id="${importId}"]`)).toBeVisible();

  // Upload page restores the same state.
  await page.getByRole("link", { name: "New import" }).click();
  await expect(page).toHaveURL(/\/imports\/new/);
  await back(page, copy.en.imports).click();
  await expect(page).toHaveURL(/\/imports\?importStatus=FAILED&parseStatus=ERROR$/);
});

test("container list search, sort, direction and consolidated filter are restored", async ({
  page,
  request,
}) => {
  await loginThroughApi(page, request);
  await present(page.context(), "en", "light");
  const list = `/containers?containerNo=${PREFIX}&consolidated=true&sort=status&direction=desc`;
  const expectList = async () => {
    const url = new URL(page.url());
    expect(url.pathname).toBe("/containers");
    expect(Object.fromEntries(url.searchParams)).toEqual({
      consolidated: "true",
      containerNo: PREFIX,
      direction: "desc",
      sort: "status",
    });
    await expect(page.getByLabel("Sort field")).toHaveValue("status");
    await expect(page.getByTestId("container-consolidated-filter")).toHaveValue("true");
    await expect(page.locator(`tr[data-record-id="${containerId}"]`)).toBeVisible();
  };

  await page.goto(list);
  await page.locator(`tr[data-record-id="${containerId}"]`)
    .getByRole("link", { name: "Open" }).click();
  await expect(page).toHaveURL(new RegExp(`/containers/${containerId}\\?returnTo=`));

  // AC5: the old "Containers" button is gone, "Import detail" still works.
  const main = page.locator("main.office-main-content");
  await expect(main.getByRole("link", { exact: true, name: "Containers" })).toHaveCount(0);
  await expect(main.getByRole("link", { name: copy.en.importDetail }))
    .toHaveAttribute("href", `/imports/${importId}`);

  // One level deeper and back keeps the list state.
  await main.getByRole("link", { name: "View modification history" }).click();
  await expect(page).toHaveURL(new RegExp(`/containers/${containerId}/corrections\\?returnTo=`));
  await page.getByRole("link", { exact: true, name: "Container detail" }).click();
  await expect(page).toHaveURL(new RegExp(`/containers/${containerId}\\?returnTo=`));
  await back(page, copy.en.containers).click();
  await page.waitForURL(/\/containers\?/);
  await expectList();

  // The quick-open box on the list is also a way into the detail page.
  const search = page.getByRole("combobox", { name: "Container or FBA number" });
  await search.fill("");
  await search.fill(PREFIX);
  await page.getByRole("option", { name: PREFIX }).click();
  await expect(page).toHaveURL(new RegExp(`/containers/${containerId}\\?returnTo=`));
  await back(page, copy.en.containers).click();
  await page.waitForURL(/\/containers\?/);
  await expectList();
});

test("POD list filter and page are restored, also through the edit page", async ({
  page,
  request,
}) => {
  await loginThroughApi(page, request);
  await present(page.context(), "en", "light");
  await page.goto(`/pod?podNumber=${PREFIX}&status=ACTIVE`);
  await page.getByRole("link", { name: "Next page" }).click();
  await expect(page).toHaveURL(/page=2/);
  const rows = page.locator("[data-pod-row]");
  await expect(rows).toHaveCount(POD_COUNT - 25);
  await page.locator(`[data-pod-row="${PREFIX}-01"]`).getByRole("link").click();
  await expect(page).toHaveURL(new RegExp(`/pod/${podId}\\?returnTo=`));
  await expect(page.locator('[data-pod-subnav="true"]')).toBeVisible();

  await page.locator('[data-pod-edit="true"]').click();
  await expect(page).toHaveURL(new RegExp(`/pod/${podId}/edit\\?returnTo=`));
  await expect(page.getByRole("link", { exact: true, name: "Cancel" }))
    .toHaveAttribute("href", `/pod/${podId}`);
  await back(page, copy.en.podDetail).click();
  await expect(page).toHaveURL(new RegExp(`/pod/${podId}\\?returnTo=`));

  await back(page, copy.en.pods).click();
  await page.waitForURL(/\/pod\?/);
  expect(Object.fromEntries(new URL(page.url()).searchParams)).toEqual({
    page: "2",
    podNumber: PREFIX,
    status: "ACTIVE",
  });
  await expect(rows).toHaveCount(POD_COUNT - 25);

  await page.locator('[data-pod-new="true"]').click();
  await expect(page.locator('[data-pod-new-page="true"]')).toBeVisible();
  await back(page, copy.en.pods).click();
  await page.waitForURL(/\/pod\?/);
  expect(new URL(page.url()).searchParams.get("page")).toBe("2");
});

test("profile list, detail and review step back one level at a time", async ({
  page,
  request,
}) => {
  await loginThroughApi(page, request);
  await present(page.context(), "en", "light");
  await page.goto("/parser-profiles");
  await page.locator(`a[href="/parser-profiles/${profileId}"]`).click();
  await expect(page).toHaveURL(new RegExp(`/parser-profiles/${profileId}$`));
  await page.goto(`/parser-profiles/${profileId}/review`);
  await expect(back(page, copy.en.profiles)).toHaveCount(0);
  await back(page, copy.en.profile).click();
  await expect(page).toHaveURL(new RegExp(`/parser-profiles/${profileId}$`));
  await back(page, copy.en.profiles).click();
  await expect(page).toHaveURL(/\/parser-profiles$/);
});

test("direct, failed and tampered detail URLs return to the default list", async ({
  page,
  request,
}) => {
  await loginThroughApi(page, request);
  await present(page.context(), "en", "light");
  const details = [
    [`/imports/${importId}`, copy.en.imports, "/imports"],
    ["/imports/new", copy.en.imports, "/imports"],
    [`/containers/${containerId}`, copy.en.containers, "/containers"],
    [`/pod/${podId}`, copy.en.pods, "/pod"],
    ["/pod/new", copy.en.pods, "/pod"],
    // Load failures keep the way back.
    [`/imports/${prefix}missing`, copy.en.imports, "/imports"],
    [`/containers/${prefix}missing`, copy.en.containers, "/containers"],
    [`/pod/${prefix}missing`, copy.en.pods, "/pod"],
    [`/pod/${prefix}missing/edit`, copy.en.podDetail, `/pod/${prefix}missing`],
  ] as const;
  for (const [route, label, parent] of details) {
    await page.goto(route);
    await expect(back(page, label), route).toHaveAttribute("href", parent);
    await expect(back(page, label), route).toHaveCount(1);
  }
  for (const tampered of [
    "https://evil.example/",
    "//evil.example/imports",
    "/admin/users",
    "/imports/new",
    "%252F%252Fevil.example",
    "%E0%A4%A",
  ]) {
    await page.goto(`/imports/${importId}?returnTo=${tampered}`);
    await expect(back(page, copy.en.imports), tampered).toHaveAttribute("href", "/imports");
    await page.goto(`/pod/${podId}?returnTo=${tampered}`);
    await expect(back(page, copy.en.pods), tampered).toHaveAttribute("href", "/pod");
  }
  await page.goto(`/imports/${importId}?returnTo=https://evil.example/`);
  await back(page, copy.en.imports).click();
  await expect(page).toHaveURL(/\/imports$/);
});

test("back links are localized, themed, keyboard reachable and stay above the title", async ({
  page,
  request,
}) => {
  test.setTimeout(600_000);
  await mkdir(path.resolve(OUTPUT_DIR), { recursive: true });
  await loginThroughApi(page, request);
  const views = [
    ["import-detail", `/imports/${importId}`, "imports"],
    ["import-error", `/imports/${prefix}missing`, "imports"],
    ["import-new", "/imports/new", "imports"],
    ["container-detail", `/containers/${containerId}`, "containers"],
    ["profile-detail", `/parser-profiles/${profileId}`, "profiles"],
    ["profile-review", `/parser-profiles/${profileId}/review`, "profile"],
    ["pod-detail", `/pod/${podId}`, "pods"],
    ["pod-new", "/pod/new", "pods"],
    ["pod-edit", `/pod/${podId}/edit`, "podDetail"],
  ] as const;
  for (const locale of ["en", "zh-CN"] as const) {
    const other = copy[locale === "en" ? "zh-CN" : "en"];
    for (const theme of ["light", "dark"] as const) {
      await present(page.context(), locale, theme);
      for (const [width, height] of [[390, 844], [1366, 768], [1920, 1080]] as const) {
        await page.setViewportSize({ height, width });
        for (const [name, route, key] of views) {
          await page.goto(route);
          const link = back(page, copy[locale][key]);
          await expect(link).toBeVisible();
          await expect(page.getByText(other[key])).toHaveCount(0);
          const box = (await link.boundingBox())!;
          const title = (await page.locator("main h1").first().boundingBox())!;
          expect(box.y + box.height, `${name} ${width}`).toBeLessThanOrEqual(title.y);
          expect(box.height, `${name} ${width} single line`).toBeLessThanOrEqual(44);
          expect(
            await page.evaluate(
              () => document.documentElement.scrollWidth <= window.innerWidth + 1,
            ),
            `${name} ${width} overflow`,
          ).toBe(true);
          await page.screenshot({
            path: `${OUTPUT_DIR}/${name}-${locale}-${theme}-${width}.png`,
          });
        }
      }
    }
  }
  await expectNoPageError(page);

  await present(page.context(), "en", "light");
  await page.goto(`/imports/${importId}`);
  const link = back(page, copy.en.imports);
  await expect(link.locator('[aria-hidden="true"]')).toHaveText("←");
  // Reach it by keyboard from the control before it, so :focus-visible applies.
  await link.focus();
  await page.keyboard.press("Tab");
  await page.keyboard.press("Shift+Tab");
  await expect(link).toBeFocused();
  expect(await link.evaluate((el) => getComputedStyle(el).outlineStyle)).not.toBe("none");
  await page.keyboard.press("Enter");
  await expect(page).toHaveURL(/\/imports$/);
});

function back(page: Page, name: string) {
  return page.locator("main").getByRole("link", { exact: true, name });
}

async function present(context: BrowserContext, locale: Locale, theme: Theme) {
  const url = new URL(E2E_BASE_URL).origin;
  await context.addCookies([
    { name: "bestar_locale", sameSite: "Lax", url, value: locale },
    { name: "bestar_theme", sameSite: "Lax", url, value: theme },
  ]);
}

function seed() {
  const sha = createHash("sha256").update(prefix).digest("hex");
  runSql(`
BEGIN;
INSERT INTO import_files (id, original_filename, storage_basename, stored_path, file_sha256,
  import_status, parse_status, error_count, updated_at)
VALUES ('${importId}', '${prefix}.xlsx', '${prefix}.xlsx', '/nonexistent/${prefix}.xlsx', '${sha}',
  'FAILED', 'ERROR', 1, now());
INSERT INTO containers (id, import_file_id, container_no, status, is_consolidated, consolidated_source, updated_at)
VALUES ('${containerId}', '${importId}', '${PREFIX}', 'PARSED', true, 'filename', now());
INSERT INTO parser_profile_families (id, stable_name, created_by_id, updated_at)
SELECT '${prefix}fam', '${prefix}', id, now() FROM users WHERE email = '${E2E_ADMIN_EMAIL.toLowerCase()}';
INSERT INTO parser_profile_versions (id, family_id, version, lifecycle, trust_state,
  mapping_definition, fingerprint_definition, matcher_version, mapping_version, created_by_id, updated_at)
SELECT '${profileId}', '${prefix}fam', 1, 'DRAFT', 'REVIEW_REQUIRED', '{}'::jsonb, '{}'::jsonb,
  'workbook-fingerprint-v1', 'parser-profile-mapping-v1', created_by_id, now()
FROM parser_profile_families WHERE id = '${prefix}fam';
INSERT INTO fulfillment_centers (id, code, address, postal_code, updated_at)
VALUES ('${prefix}fc', '${PREFIX}', 'E2E fixture address', 'T0T 0T0', now());
INSERT INTO pod_documents (id, pod_sequence, pod_number, fulfillment_center_id, status,
  current_revision_no, created_at, updated_at)
SELECT '${prefix}pod' || lpad(n::text, 2, '0'), -1 * (${1 + Math.floor(Math.random() * 20_000_000)} * 100 + n),
  '${PREFIX}-' || lpad(n::text, 2, '0'), '${prefix}fc', 'ACTIVE', 1,
  now() - interval '1 day' + n * interval '1 minute', now()
FROM generate_series(1, ${POD_COUNT}) AS n;
INSERT INTO pod_revisions (id, pod_document_id, revision_no, idempotency_key,
  fulfillment_center_code, fulfillment_center_address, isa_id, appointment_at,
  delivery_date_text, delivery_date_text_is_default, total_pallets, total_cartons,
  warnings, render_payload, generation_status)
VALUES ('${prefix}rev', '${podId}', 1, '${prefix}key', '${PREFIX}', 'E2E fixture address',
  '8800112233', now(), 'E2E', false, 1, 1, '[]'::jsonb, '{}'::jsonb, 'FAILED');
INSERT INTO pod_revision_containers (id, revision_id, position, container_id, container_no,
  system_pallets, used_pallets, default_pallets, pallet_count)
VALUES ('${prefix}rc', '${prefix}rev', 1, '${containerId}', '${PREFIX}', 1, 0, 1, 1);
UPDATE pod_documents SET current_revision_id = '${prefix}rev' WHERE id = '${podId}';
COMMIT;`);
}

function cleanup() {
  runSql(`
BEGIN;
UPDATE pod_documents SET current_revision_id = NULL WHERE id LIKE '${prefix}%';
DELETE FROM pod_revision_containers WHERE id = '${prefix}rc';
DELETE FROM pod_revisions WHERE id = '${prefix}rev';
DELETE FROM pod_documents WHERE id LIKE '${prefix}%';
DELETE FROM fulfillment_centers WHERE id = '${prefix}fc';
DELETE FROM parser_profile_versions WHERE id = '${profileId}';
DELETE FROM parser_profile_families WHERE id = '${prefix}fam';
DELETE FROM containers WHERE id = '${containerId}';
DELETE FROM import_files WHERE id = '${importId}';
COMMIT;`);
}

function runSql(input: string) {
  const result = spawnSync(
    "psql",
    [
      "-h", process.env.POSTGRES_HOST!,
      "-U", process.env.POSTGRES_USER!,
      "-d", process.env.POSTGRES_DB!,
      "-v", "ON_ERROR_STOP=1",
    ],
    {
      encoding: "utf8",
      env: { ...process.env, PGPASSWORD: process.env.POSTGRES_PASSWORD },
      input,
    },
  );
  expect(result.status, result.stderr).toBe(0);
}
