import test from "node:test";
import assert from "node:assert/strict";
import {
  CONTAINER_CONSOLIDATED_FILTER_OPTIONS,
  containerConsolidationBadge,
  containerIndexHref,
  nextContainerIndexSort,
  normalizeContainerIndexFilters,
} from "../src/components/containers/container-index-flow";
import { containerStatusLabel } from "../src/components/containers/container-files-flow";
import { formatLocalizedOperationalDateTime } from "../src/lib/date-time";
import { createTranslator } from "../src/lib/i18n/translator";

test("container index URL filters normalize defaults and reject unstable machine values", () => {
  assert.deepEqual(normalizeContainerIndexFilters({}), {
    direction: "desc",
    sort: "createdAt",
  });
  assert.deepEqual(
    normalizeContainerIndexFilters({
      containerNo: ["  AB12  ", "ignored"],
      direction: "asc",
      sort: "containerNo",
    }),
    { containerNo: "AB12", direction: "asc", sort: "containerNo" },
  );
  assert.deepEqual(
    normalizeContainerIndexFilters({
      containerNo: "   ",
      direction: "sideways",
      sort: "translated-status",
    }),
    { direction: "desc", sort: "createdAt" },
  );
});

test("container index URLs serialize only stable English values and preserve search", () => {
  assert.equal(
    containerIndexHref({
      containerNo: "AB 12",
      direction: "asc",
      sort: "status",
    }),
    "/containers?containerNo=AB+12&sort=status&direction=asc",
  );
  assert.equal(
    containerIndexHref({ direction: "desc", sort: "createdAt" }),
    "/containers?sort=createdAt&direction=desc",
  );
});

test("container lifecycle and review filters preserve the dashboard URL context", () => {
  const filters = normalizeContainerIndexFilters({
    code: "LOADING_IN_PROGRESS",
    from: "dashboard",
    lifecycleStatus: "LOADING_IN_PROGRESS",
    review: "invalid",
  });
  assert.deepEqual(filters, {
    code: "LOADING_IN_PROGRESS",
    direction: "desc",
    from: "dashboard",
    lifecycleStatus: "LOADING_IN_PROGRESS",
    sort: "createdAt",
  });
  assert.equal(
    containerIndexHref(filters),
    "/containers?lifecycleStatus=LOADING_IN_PROGRESS&from=dashboard&code=LOADING_IN_PROGRESS&sort=createdAt&direction=desc",
  );
});

test("sort toggle uses field-specific defaults then reverses the active direction", () => {
  assert.deepEqual(
    nextContainerIndexSort({ direction: "desc", sort: "createdAt" }, "containerNo"),
    { direction: "asc", sort: "containerNo" },
  );
  assert.deepEqual(
    nextContainerIndexSort({ direction: "asc", sort: "status" }, "status"),
    { direction: "desc", sort: "status" },
  );
  assert.deepEqual(
    nextContainerIndexSort({ direction: "desc", sort: "status" }, "status"),
    { direction: "asc", sort: "status" },
  );
});

test("created time uses locale-aware Edmonton formatting while status stays enum-localized", () => {
  const value = "2026-07-13T09:29:26.000Z";
  const english = formatLocalizedOperationalDateTime(value, "en");
  const chinese = formatLocalizedOperationalDateTime(value, "zh-CN");

  assert.match(english, /2026/);
  assert.match(english, /Jul/);
  assert.match(chinese, /2026年/);
  assert.notEqual(english, chinese);
  assert.equal(containerStatusLabel("LABELS_GENERATED", "en"), "Labels generated");
  assert.equal(containerStatusLabel("LABELS_GENERATED", "zh-CN"), "已生成面单");
});

test("FILE-UPLOAD-03 consolidated filter keeps only stable values and round-trips in the URL", () => {
  assert.deepEqual(normalizeContainerIndexFilters({ consolidated: "true" }), {
    consolidated: "true",
    direction: "desc",
    sort: "createdAt",
  });
  assert.deepEqual(normalizeContainerIndexFilters({ consolidated: "false" }), {
    consolidated: "false",
    direction: "desc",
    sort: "createdAt",
  });
  for (const unstable of ["拼柜", "yes", "TRUE", ""]) {
    assert.deepEqual(normalizeContainerIndexFilters({ consolidated: unstable }), {
      direction: "desc",
      sort: "createdAt",
    });
  }
  assert.equal(
    containerIndexHref({
      consolidated: "true",
      containerNo: "ECMU",
      direction: "desc",
      sort: "createdAt",
    }),
    "/containers?containerNo=ECMU&consolidated=true&sort=createdAt&direction=desc",
  );
});

test("FILE-UPLOAD-03 consolidated badge and filter copy are single-language in en and zh", () => {
  assert.equal(containerConsolidationBadge(false, "filename"), null);
  assert.equal(containerConsolidationBadge(undefined, null), null);

  const expected: Record<string, { badge: string; options: string[] }> = {
    en: {
      badge: "Consolidated",
      options: ["All containers", "Consolidated only", "Not consolidated"],
    },
    "zh-CN": { badge: "拼柜", options: ["全部柜子", "仅拼柜", "非拼柜"] },
  };
  for (const locale of ["en", "zh-CN"] as const) {
    const { t } = createTranslator(locale);
    for (const source of ["filename", "content", "legacy_container_no"]) {
      const badge = containerConsolidationBadge(true, source);
      assert.ok(badge);
      assert.equal(t(badge.labelKey), expected[locale].badge);
      assert.ok(badge.sourceKey);
      const title = `${t(badge.titleKey)} ${t(badge.sourceKey)}`;
      if (locale === "en") assert.doesNotMatch(title, /[㐀-鿿]/u);
      else assert.match(t(badge.sourceKey), /[㐀-鿿]/u);
    }
    assert.equal(containerConsolidationBadge(true, "unknown")?.sourceKey, null);
    assert.deepEqual(
      CONTAINER_CONSOLIDATED_FILTER_OPTIONS.map((option) => t(option.labelKey)),
      expected[locale].options,
    );
    assert.equal(t("i18n.containers.consolidated.filterLabel"), expected[locale].badge);
  }
  assert.deepEqual(
    CONTAINER_CONSOLIDATED_FILTER_OPTIONS.map((option) => option.value),
    ["", "true", "false"],
  );
});
