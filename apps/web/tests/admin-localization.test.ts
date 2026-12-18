import assert from "node:assert/strict";
import test from "node:test";
import {
  permissionCategoryLabel,
  permissionDescriptionLabel,
} from "../src/lib/i18n/admin-labels";
import {
  operationalSettingCategoryLabel,
  operationalSettingFieldDescription,
  operationalSettingFieldLabel,
  operationalSettingOptionLabel,
} from "../src/lib/i18n/operational-settings-labels";

test("admin permission labels derive from stable category and permission codes", () => {
  assert.equal(permissionCategoryLabel("unloading_wage", "en"), "unloading wage records");
  assert.equal(permissionCategoryLabel("unloading_wage", "zh-CN"), "卸柜工资记录");
  assert.equal(
    permissionDescriptionLabel("unloading_wage.settle", "en"),
    "Settle unloading wage records.",
  );
  assert.equal(
    permissionDescriptionLabel("scan.create", "zh-CN"),
    "扫码托盘。",
  );
  assert.equal(
    permissionDescriptionLabel("legacy.unknown", "zh-CN"),
    "权限说明不可用。",
  );
});

test("operational settings labels derive from stable field keys and option values", () => {
  assert.equal(
    operationalSettingCategoryLabel("Operational profile", "zh-CN"),
    "运营配置",
  );
  assert.equal(operationalSettingFieldLabel("siteName", "zh-CN"), "站点名称");
  // WEB-OPS-13: no page shows the site name, so the description no longer says so.
  assert.equal(
    operationalSettingFieldDescription("siteName", "zh-CN"),
    "本仓库站点的名称，仅供参考，其他页面不显示。",
  );
  assert.equal(
    operationalSettingFieldDescription("deliveryPhase", "zh-CN"),
    "本系统当前的上线阶段，仅供参考。",
  );
  assert.doesNotMatch(
    operationalSettingFieldDescription("deliveryPhase", "en"),
    /dashboard/i,
  );
  assert.equal(
    operationalSettingOptionLabel(
      "manualCorrectionPolicy",
      "audit_required",
      "zh-CN",
    ),
    "必须审计",
  );
  assert.equal(
    operationalSettingFieldLabel("unknownSetting", "zh-CN"),
    "设置 unknownSetting",
  );
  assert.equal(
    operationalSettingCategoryLabel("Pallet calculation", "zh-CN"),
    "托盘计算",
  );
  assert.equal(
    operationalSettingFieldLabel("palletLengthM", "en"),
    "Pallet length m",
  );
  assert.equal(
    operationalSettingFieldLabel("palletWidthM", "zh-CN"),
    "托盘宽度（米）",
  );
  assert.equal(
    operationalSettingFieldDescription("palletLengthM", "zh-CN"),
    "用于托盘规则的托盘底面长度，单位为米。",
  );
});
