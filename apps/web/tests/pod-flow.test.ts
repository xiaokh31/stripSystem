import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import type {
  AuthUserResponse,
  PodCandidatesResponse,
  PodRevisionContainer,
} from "../src/lib/api-client";
import {
  POD_ERROR_CODES_WITH_MESSAGES,
  composerContainerFromCandidates,
  composerContainerFromRevision,
  composerLineWarnings,
  composerSelections,
  composerTotals,
  containerIdForErrorPath,
  idempotencyKeyFor,
  lineFbaEditable,
  lineFieldChanged,
  lineIdForErrorPath,
  palletAdjusted,
  palletInputValid,
  podAuditEventKey,
  podErrorKey,
  podFieldErrors,
  podGenerationKey,
  podWarningKey,
  type ComposerContainer,
} from "../src/components/pod/pod-flow";
import { permissionDescriptionLabel } from "../src/lib/i18n/admin-labels";
import { enMessages } from "../src/lib/i18n/locales/en";
import { zhMessages } from "../src/lib/i18n/locales/zh";
import { operationalUsDateTimeText } from "../src/lib/date-time";
import { podDocumentAbilities } from "../src/lib/permissions";

// Boundary fixtures only: identifiers are synthetic, never real FBA/Ref#/container values.
function candidates(overrides: Partial<PodCandidatesResponse> = {}): PodCandidatesResponse {
  return {
    container: { id: "c1", containerNo: "TSTU0000001" },
    fulfillmentCenter: { id: "fc1", code: "TST1" },
    systemPallets: 10,
    usedPallets: 4,
    defaultPallets: 6,
    lines: [
      {
        containerLineId: "l2",
        lineNo: 2,
        fbaShipmentId: null,
        referenceNo: null,
        cartons: 5,
        weightKg: null,
        warnings: [{ code: "FBA_MISSING", field: "fbaShipmentId" }],
      },
      {
        containerLineId: "l1",
        lineNo: 1,
        fbaShipmentId: "FBATEST0001",
        referenceNo: "REFTEST1",
        cartons: 12,
        weightKg: "18.00",
        warnings: [{ code: "POD_FBA_ON_OTHER_POD", podNumbers: ["POD-000001"] }],
      },
    ],
    ...overrides,
  };
}

function edit(container: ComposerContainer, lineId: string, patch: Partial<ComposerContainer["lines"][number]["edit"]>, selected?: boolean): ComposerContainer {
  return {
    ...container,
    lines: container.lines.map((line) =>
      line.containerLineId === lineId
        ? { ...line, selected: selected ?? line.selected, edit: { ...line.edit, ...patch } }
        : line,
    ),
  };
}

test("a new container ticks every line, sorts by line number and defaults the pallets", () => {
  const container = composerContainerFromCandidates(candidates());
  assert.deepEqual(container.lines.map((line) => line.lineNo), [1, 2]);
  assert.equal(container.lines.every((line) => line.selected), true);
  assert.equal(container.palletInput, "6");
  assert.equal(palletAdjusted(container), false);
  assert.deepEqual(composerTotals([container]), {
    pallets: 6,
    cartons: 17,
    selectedLines: 2,
    lines: 2,
  });
});

test("pallet edits are flagged as manual and sent only when they differ from the default", () => {
  const base = composerContainerFromCandidates(candidates());
  assert.equal(composerSelections([base])[0].palletOverride, undefined);
  const adjusted = { ...base, palletInput: "3" };
  assert.equal(palletAdjusted(adjusted), true);
  assert.equal(composerSelections([adjusted])[0].palletOverride, 3);
  assert.equal(composerTotals([adjusted]).pallets, 3);
  const invalid = { ...base, palletInput: "2.5" };
  assert.equal(palletInputValid(invalid), false);
  assert.equal(palletAdjusted(invalid), false);
});

test("unticked lines leave the payload and the display totals", () => {
  const container = edit(composerContainerFromCandidates(candidates()), "l2", {}, false);
  assert.deepEqual(composerSelections([container])[0].lines, [{ containerLineId: "l1" }]);
  assert.deepEqual(composerTotals([container]), {
    pallets: 6,
    cartons: 12,
    selectedLines: 1,
    lines: 2,
  });
});

test("overrides are sent only for values that differ from the source", () => {
  let container = composerContainerFromCandidates(candidates());
  container = edit(container, "l1", { referenceNo: " REFTEST1 ", cartons: "12", weightKg: "18" });
  assert.deepEqual(composerSelections([container])[0].lines[0], { containerLineId: "l1" });
  container = edit(container, "l1", { referenceNo: "REFTEST2", cartons: "11", weightKg: "17.5" });
  container = edit(container, "l2", { fbaShipmentId: " fbatest0002 " });
  const lines = composerSelections([container])[0].lines;
  assert.deepEqual(lines[0], {
    containerLineId: "l1",
    overrideReferenceNo: "REFTEST2",
    overrideCartons: 11,
    overrideWeightKg: "17.5",
  });
  assert.deepEqual(lines[1], { containerLineId: "l2", overrideFbaShipmentId: "FBATEST0002" });
  const line1 = container.lines.find((line) => line.containerLineId === "l1")!;
  assert.equal(lineFieldChanged(line1, "cartons"), true);
  assert.equal(lineFieldChanged(line1, "fbaShipmentId"), false);
});

test("live line warnings follow the current values", () => {
  let container = composerContainerFromCandidates(candidates());
  const missing = container.lines.find((line) => line.containerLineId === "l2")!;
  assert.deepEqual(
    composerLineWarnings(missing).map((warning) => warning.code),
    ["FBA_MISSING", "REFERENCE_MISSING", "WEIGHT_MISSING"],
  );
  assert.equal(lineFbaEditable(missing), true);
  const onOther = container.lines.find((line) => line.containerLineId === "l1")!;
  assert.deepEqual(composerLineWarnings(onOther), [
    { code: "POD_FBA_ON_OTHER_POD", podNumbers: ["POD-000001"] },
  ]);
  assert.equal(lineFbaEditable(onOther), false);
  container = edit(container, "l2", { fbaShipmentId: "FBATEST0003", referenceNo: "R", weightKg: "1" });
  assert.deepEqual(
    composerLineWarnings(container.lines.find((line) => line.containerLineId === "l2")!),
    [],
  );
});

test("a row covered by a merged weight says merged, not missing, until a weight is entered (FILE-UPLOAD-04)", () => {
  const merged = { field: "weightKg", mergedFirstRow: 24, mergedLastRow: 26 };
  let container = composerContainerFromCandidates(
    candidates({
      lines: [
        {
          containerLineId: "a24",
          lineNo: 24,
          fbaShipmentId: "FBATEST0024",
          referenceNo: "REFTEST24",
          cartons: 9,
          weightKg: "864.310",
          warnings: [{ code: "MERGED_CELL_VALUE_TOTAL", ...merged }],
        },
        {
          containerLineId: "c25",
          lineNo: 25,
          fbaShipmentId: "FBATEST0025",
          referenceNo: "REFTEST25",
          cartons: 4,
          weightKg: null,
          warnings: [{ code: "MERGED_CELL_VALUE_SHARED", ...merged }],
        },
      ],
    }),
  );
  const line = (id: string) => container.lines.find((item) => item.containerLineId === id)!;
  assert.deepEqual(composerLineWarnings(line("c25")), [
    { code: "MERGED_CELL_VALUE_SHARED", ...merged },
  ]);
  assert.deepEqual(composerLineWarnings(line("a24")), [
    { code: "MERGED_CELL_VALUE_TOTAL", ...merged },
  ]);
  container = edit(container, "c25", { weightKg: "300" });
  container = edit(container, "a24", { weightKg: "500" });
  assert.deepEqual(composerLineWarnings(line("c25")), []);
  assert.deepEqual(composerLineWarnings(line("a24")), []);
  // Entering the source value again is "unchanged": the total hint is back.
  container = edit(container, "a24", { weightKg: "864.31" });
  assert.deepEqual(
    composerLineWarnings(line("a24")).map((warning) => warning.code),
    ["MERGED_CELL_VALUE_TOTAL"],
  );
});

test("merged cartons: covered rows say merged while empty, the anchor shows the total", () => {
  const merged = { field: "cartons", mergedFirstRow: 5, mergedLastRow: 6 };
  let container = composerContainerFromCandidates(
    candidates({
      lines: [
        {
          containerLineId: "a5",
          lineNo: 5,
          fbaShipmentId: "FBATEST0005",
          referenceNo: "REFTEST5",
          cartons: 40,
          weightKg: "10",
          warnings: [{ code: "MERGED_CELL_VALUE_TOTAL", ...merged }],
        },
        {
          containerLineId: "c6",
          lineNo: 6,
          fbaShipmentId: "FBATEST0006",
          referenceNo: "REFTEST6",
          cartons: null,
          weightKg: "10",
          warnings: [{ code: "MERGED_CELL_VALUE_SHARED", ...merged }],
        },
      ],
    }),
  );
  const line = (id: string) => container.lines.find((item) => item.containerLineId === id)!;
  assert.deepEqual(composerLineWarnings(line("c6")), [{ code: "MERGED_CELL_VALUE_SHARED", ...merged }]);
  assert.deepEqual(composerLineWarnings(line("a5")), [{ code: "MERGED_CELL_VALUE_TOTAL", ...merged }]);
  container = edit(container, "c6", { cartons: "20" });
  container = edit(container, "a5", { cartons: "20" });
  assert.deepEqual(composerLineWarnings(line("c6")), []);
  assert.deepEqual(composerLineWarnings(line("a5")), []);
});

test("an edit restores ticks, overrides and pallet override from the saved revision", () => {
  const saved: PodRevisionContainer = {
    containerId: "c1",
    containerNo: "TSTU0000001",
    position: 0,
    systemPallets: 10,
    usedPallets: 0,
    defaultPallets: 10,
    palletOverride: 7,
    palletCount: 7,
    lines: [
      {
        containerLineId: "l1",
        lineNo: 1,
        position: 0,
        source: { fbaShipmentId: "FBATEST0001", referenceNo: "REFTEST1", cartons: 12, weightKg: "18.00" },
        override: { fbaShipmentId: null, referenceNo: null, cartons: 10, weightKg: null },
        fbaShipmentId: "FBATEST0001",
        referenceNo: "REFTEST1",
        cartons: 10,
        weightKg: "18.00",
        warnings: [],
      },
    ],
  };
  const fresh = candidates({ usedPallets: 0, defaultPallets: 10, lines: candidates().lines.map((line) => ({ ...line, warnings: line.warnings.filter((w) => w.code !== "POD_FBA_ON_OTHER_POD") })) });
  const container = composerContainerFromCandidates(fresh, saved);
  assert.equal(container.palletInput, "7");
  assert.equal(palletAdjusted(container), true);
  assert.deepEqual(
    container.lines.map((line) => [line.containerLineId, line.selected, line.edit.cartons]),
    [
      ["l1", true, "10"],
      ["l2", false, "5"],
    ],
  );
  assert.deepEqual(composerSelections([container])[0], {
    containerId: "c1",
    palletOverride: 7,
    lines: [{ containerLineId: "l1", overrideCartons: 10 }],
  });
  const fallback = composerContainerFromRevision(saved);
  assert.equal(fallback.lines.length, 1);
  assert.equal(fallback.lines[0].edit.cartons, "10");
});

test("idempotency keys are reused for a retried identical save and renewed on change", () => {
  let counter = 0;
  const next = () => `pod-web-key-${(counter += 1)}`;
  const first = idempotencyKeyFor(null, "a", next);
  assert.equal(idempotencyKeyFor(first, "a", next), first);
  assert.equal(idempotencyKeyFor(first, "b", next).key, "pod-web-key-2");
  assert.match(first.key, /^[A-Za-z0-9._:-]{8,128}$/);
});

test("validation paths map back to the ticked line and container", () => {
  const a = edit(composerContainerFromCandidates(candidates()), "l1", {}, false);
  const b = composerContainerFromCandidates(
    candidates({ container: { id: "c2", containerNo: "TSTU0000002" } }),
  );
  assert.equal(lineIdForErrorPath([a, b], "containers[0].lines[0].overrideCartons"), "l2");
  assert.equal(lineIdForErrorPath([a, b], "containers[1].lines[1].overrideWeightKg"), "l2");
  assert.equal(containerIdForErrorPath([a, b], "containers[1].palletOverride"), "c2");
  assert.equal(lineIdForErrorPath([a, b], "isaId"), null);
  assert.deepEqual(
    podFieldErrors({ errors: [{ code: "POD_ISA_INVALID", path: "isaId" }, { nope: 1 }] }),
    [{ code: "POD_ISA_INVALID", path: "isaId" }],
  );
});

test("every POD stable code from the API has a localized message in both catalogs", () => {
  const source = fs.readFileSync(
    path.resolve(process.cwd(), "../api/src/pod-documents/pod-rules.ts"),
    "utf8",
  );
  const codes = [...source.matchAll(/'(POD_[A-Z_]+)'/g)]
    .map((match) => match[1])
    .filter((code) => !code.startsWith("POD_RENDER") && code !== "POD_FBA_ON_OTHER_POD");
  assert.ok(codes.length >= 30);
  for (const code of codes) {
    assert.ok(POD_ERROR_CODES_WITH_MESSAGES.includes(code), `${code} has no message`);
    const key = podErrorKey(code);
    assert.notEqual(key, "i18n.pod.error.requestFailed", code);
    assert.ok(key in enMessages && key in zhMessages, code);
  }
  for (const code of [
    "POD_FBA_ON_OTHER_POD",
    "REFERENCE_MISSING",
    "WEIGHT_MISSING",
    "FBA_MISSING",
    "FBA_MULTIPLE_IN_CELL",
    "FBA_TEXT_TRIMMED",
    "FBA_FORMAT_INVALID",
  ]) {
    assert.notEqual(podWarningKey(code), "i18n.pod.warning.unknown", code);
  }
  for (const status of ["QUEUED", "GENERATED", "FAILED"]) {
    assert.notEqual(podGenerationKey(status), "i18n.pod.generation.unknown");
  }
  for (const event of [
    "CREATED",
    "REVISED",
    "GENERATED",
    "GENERATION_FAILED",
    "PDF_DOWNLOADED",
    "XLSX_DOWNLOADED",
    "PRINT_REQUESTED",
    "VOIDED",
  ]) {
    assert.notEqual(podAuditEventKey(event), "i18n.pod.audit.other", event);
  }
});

test("POD permission helpers and role labels follow pod.document grants", () => {
  const user = (permissions: string[]) =>
    ({ id: "u", email: null, name: null, roles: [], permissions }) as unknown as AuthUserResponse;
  assert.deepEqual(podDocumentAbilities(user(["pod.document.read", "pod.document.print"])), {
    read: true,
    create: false,
    update: false,
    print: true,
    void: false,
  });
  assert.equal(permissionDescriptionLabel("pod.document.print", "en").includes("unavailable"), false);
  assert.notEqual(
    permissionDescriptionLabel("pod.document.void", "zh-CN"),
    permissionDescriptionLabel("unknown.code", "zh-CN"),
  );
});

test("default printed time follows the API format in operational time", () => {
  assert.equal(
    operationalUsDateTimeText("2026-12-15T16:30:00.000Z"),
    "12/15/2026 10:30 MDT",
  );
  assert.equal(operationalUsDateTimeText("2026-07-01T18:05:00.000Z"), "07/01/2026 12:05 MDT");
});
