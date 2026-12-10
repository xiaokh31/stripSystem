import test from "node:test";
import assert from "node:assert/strict";
import type {
  AuthUserResponse,
  FulfillmentCenterImportResponse,
} from "../src/lib/api-client";
import {
  canConfirmImport,
  importRowResultKey,
  importRowStatusKey,
  importRowTone,
  sourceLabelKey,
  warehouseListErrorKey,
} from "../src/components/pod/warehouse-list-flow";
import { permissionDescriptionLabel } from "../src/lib/i18n/admin-labels";
import { createTranslator } from "../src/lib/i18n/translator";
import {
  canManagePodWarehouses,
  canReadPodWarehouses,
} from "../src/lib/permissions";

function user(roles: string[], permissions: string[]): AuthUserResponse {
  return { id: "u", email: null, name: null, roles, permissions } as AuthUserResponse;
}

test("Warehouse List permission helpers follow pod.warehouse grants", () => {
  const office = user(["OFFICE"], ["pod.warehouse.read", "pod.warehouse.manage"]);
  const manager = user(["WAREHOUSE_MANAGER"], ["pod.warehouse.read"]);
  const warehouse = user(["WAREHOUSE"], ["scan.create"]);
  assert.equal(canReadPodWarehouses(office), true);
  assert.equal(canManagePodWarehouses(office), true);
  assert.equal(canReadPodWarehouses(manager), true);
  assert.equal(canManagePodWarehouses(manager), false);
  assert.equal(canReadPodWarehouses(warehouse), false);
  assert.equal(canManagePodWarehouses(null), false);
});

test("every stable Warehouse List code has a message in both locales", () => {
  const codes = [
    "FC_ADDRESS_INVALID",
    "FC_CODE_DUPLICATE",
    "FC_CODE_INVALID",
    "FC_IMPORT_FILE_INVALID",
    "FC_IMPORT_FILE_REQUIRED",
    "FC_IMPORT_MACRO_REJECTED",
    "FC_IMPORT_SHEET_INVALID",
    "FC_IMPORT_STALE_PREVIEW",
    "FC_IMPORT_TOO_MANY_ROWS",
    "FC_IN_USE",
    "FC_NOT_FOUND",
    "FC_POSTAL_CODE_INVALID",
  ];
  const en = createTranslator("en");
  const zh = createTranslator("zh-CN");
  for (const code of codes) {
    const key = warehouseListErrorKey(code);
    assert.notEqual(key, "i18n.pod.warehouseList.error.requestFailed", code);
    assert.doesNotMatch(en.t(key), /[㐀-鿿]/u);
    assert.match(zh.t(key), /[㐀-鿿]/u);
  }
  assert.equal(
    warehouseListErrorKey("SOMETHING_ELSE"),
    "i18n.pod.warehouseList.error.requestFailed",
  );
  assert.equal(warehouseListErrorKey(undefined), "i18n.pod.warehouseList.error.requestFailed");
});

test("import rows map statuses, result codes and tones", () => {
  assert.equal(importRowStatusKey("NEW"), "i18n.pod.warehouseList.rowStatus.new");
  assert.equal(importRowStatusKey("SAME"), "i18n.pod.warehouseList.rowStatus.same");
  assert.equal(importRowStatusKey("CONFLICT"), "i18n.pod.warehouseList.rowStatus.conflict");
  assert.equal(importRowStatusKey("INVALID"), "i18n.pod.warehouseList.rowStatus.invalid");
  for (const code of [
    "FC_IMPORT_NEW",
    "FC_IMPORT_SAME",
    "FC_IMPORT_CONFLICT",
    "FC_POSTAL_CODE_INVALID",
    "FC_CODE_INVALID",
    "FC_ADDRESS_INVALID",
    "FC_IMPORT_DUPLICATE_IN_FILE",
  ]) {
    assert.notEqual(importRowResultKey(code), "i18n.pod.warehouseList.rowResult.unknown", code);
  }
  assert.deepEqual(
    ["NEW", "SAME", "CONFLICT", "INVALID"].map(importRowTone),
    ["success", "neutral", "warning", "danger"],
  );
  assert.equal(sourceLabelKey("IMPORT"), "i18n.pod.warehouseList.sourceImport");
  assert.equal(sourceLabelKey("MANUAL"), "i18n.pod.warehouseList.sourceManual");
});

test("confirm is offered only for a preview with new rows", () => {
  const preview = {
    status: "PREVIEWED",
    counts: { rowCount: 3, newCount: 1, sameCount: 1, conflictCount: 0, invalidCount: 1 },
  } as FulfillmentCenterImportResponse;
  assert.equal(canConfirmImport(preview), true);
  assert.equal(canConfirmImport({ ...preview, counts: { ...preview.counts, newCount: 0 } }), false);
  assert.equal(canConfirmImport({ ...preview, status: "CONFIRMED" }), false);
  assert.equal(canConfirmImport(null), false);
});

test("admin permission labels describe the three-part POD Warehouse List codes", () => {
  assert.equal(
    permissionDescriptionLabel("pod.warehouse.manage", "en"),
    "Manage POD Warehouse List.",
  );
  assert.match(permissionDescriptionLabel("pod.warehouse.read", "zh-CN"), /读取/u);
  assert.equal(
    permissionDescriptionLabel("attendance.rows.delete", "en"),
    createTranslator("en").t("i18n.admin.permissionDescriptionUnavailable"),
  );
});
