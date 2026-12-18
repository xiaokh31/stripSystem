import assert from "node:assert/strict";
import test from "node:test";
import {
  editableValuesFromDraft,
  operationalTimeZoneMismatch,
  type OperationalSettingField,
} from "../src/components/settings/operational-settings-flow";
import {
  operationalSettingReadOnlyReasonLabel,
  operationalSettingValueLabel,
  operationalTimeZoneMismatchMessage,
} from "../src/lib/i18n/operational-settings-labels";

// WEB-OPS-13: read-only settings show the value the system uses, localized.

test("read-only text values are shown in the current language", () => {
  assert.equal(
    operationalSettingValueLabel(
      field("reportTemplateName", "text", "Company Excel template"),
      "zh-CN",
    ),
    "公司 Excel 模板",
  );
  assert.equal(
    operationalSettingValueLabel(
      field("reportTemplateName", "text", "Company Excel template"),
      "en",
    ),
    "Company Excel template",
  );
  assert.equal(
    operationalSettingValueLabel(
      field("siteName", "text", "Bestar Warehouse Office"),
      "zh-CN",
    ),
    "Bestar 仓库办公室",
  );
  assert.equal(
    operationalSettingValueLabel(
      field(
        "backupPolicy",
        "textarea",
        "Daily PostgreSQL backup before schema migrations.",
      ),
      "zh-CN",
    ),
    "数据库结构迁移前执行每日 PostgreSQL 备份。",
  );
  assert.equal(
    operationalSettingValueLabel(
      field(
        "storagePolicy",
        "textarea",
        "Persistent upload, report, and label file storage.",
      ),
      "zh-CN",
    ),
    "持久化上传、报告和面单文件存储。",
  );
});

test("read-only select values use the option catalog and numbers stay raw", () => {
  assert.equal(
    operationalSettingValueLabel(field("deliveryPhase", "select", "Production"), "zh-CN"),
    "生产环境",
  );
  assert.equal(
    operationalSettingValueLabel(field("runtimeMode", "select", "docker_compose"), "zh-CN"),
    "Docker Compose 全栈",
  );
  assert.equal(
    operationalSettingValueLabel(
      field("duplicateImportPolicy", "select", "block"),
      "zh-CN",
    ),
    "阻止重复上传",
  );
  assert.equal(
    operationalSettingValueLabel(
      field("operationalTimeZone", "select", "America/Edmonton"),
      "zh-CN",
    ),
    "卡尔加里 / 埃德蒙顿",
  );
  assert.equal(
    operationalSettingValueLabel(field("qrTargetSizeMm", "number", "25"), "zh-CN"),
    "25",
  );
});

test("a value without a catalog entry is shown as it is, in either language", () => {
  for (const locale of ["en", "zh-CN"] as const) {
    assert.equal(
      operationalSettingValueLabel(
        field("operationalTimeZone", "select", "America/Regina"),
        locale,
      ),
      "America/Regina",
    );
    assert.equal(
      operationalSettingValueLabel(field("siteName", "text", "Bestar CCA"), locale),
      "Bestar CCA",
    );
  }
});

test("each read-only reason has localized copy", () => {
  assert.equal(
    operationalSettingReadOnlyReasonLabel("SYSTEM_FIXED", "zh-CN"),
    "由系统固定，不能在这里修改。",
  );
  assert.equal(
    operationalSettingReadOnlyReasonLabel("DEPLOYMENT_CONFIG", "zh-CN"),
    "由部署配置决定。要修改，需要修改部署配置并重启服务。",
  );
  assert.equal(
    operationalSettingReadOnlyReasonLabel("SYSTEM_FIXED", "en"),
    "Fixed by the system. It cannot be changed here.",
  );
  assert.equal(
    operationalSettingReadOnlyReasonLabel("DEPLOYMENT_CONFIG", "en"),
    "Set by the deployment configuration. To change it, change the deployment configuration and restart the services.",
  );
});

test("the time zone warning appears only when the API and the web disagree", () => {
  const fields = [
    field("operationalTimeZone", "select", "America/Vancouver", "DEPLOYMENT_CONFIG"),
  ];
  assert.deepEqual(operationalTimeZoneMismatch(fields, "America/Edmonton"), {
    apiTimeZone: "America/Vancouver",
    webTimeZone: "America/Edmonton",
  });
  assert.equal(
    operationalTimeZoneMismatch(
      [field("operationalTimeZone", "select", "America/Edmonton", "DEPLOYMENT_CONFIG")],
      "America/Edmonton",
    ),
    null,
  );
  assert.equal(operationalTimeZoneMismatch([], "America/Edmonton"), null);

  const zh = operationalTimeZoneMismatchMessage(
    { apiTimeZone: "America/Vancouver", webTimeZone: "America/Edmonton" },
    "zh-CN",
  );
  assert.match(zh, /America\/Vancouver/);
  assert.match(zh, /America\/Edmonton/);
  assert.match(zh, /部署配置/);
  assert.doesNotMatch(zh, /\b(the|deployment|time zone|uses)\b/i);
  const en = operationalTimeZoneMismatchMessage(
    { apiTimeZone: "America/Vancouver", webTimeZone: "America/Edmonton" },
    "en",
  );
  assert.match(en, /America\/Vancouver/);
  assert.doesNotMatch(en, /[\u4e00-\u9fff]/);
});

test("saving submits only editable settings", () => {
  const fields = [
    field("palletLengthM", "number", "1.0", null),
    field("unloadingWageOceanContainerRateCad", "number", "300", null),
    field("siteName", "text", "Bestar Warehouse Office"),
    field("operationalTimeZone", "select", "America/Edmonton", "DEPLOYMENT_CONFIG"),
  ];
  assert.deepEqual(
    editableValuesFromDraft(fields, {
      operationalTimeZone: "UTC",
      palletLengthM: "1.1",
      siteName: "Changed",
    }),
    { palletLengthM: "1.1", unloadingWageOceanContainerRateCad: "300" },
  );
});

function field(
  key: string,
  inputType: OperationalSettingField["inputType"],
  value: string,
  readOnlyReason: OperationalSettingField["readOnlyReason"] = "SYSTEM_FIXED",
): OperationalSettingField {
  return {
    category: "Operational profile",
    defaultValue: value,
    description: "",
    editable: readOnlyReason === null,
    inputType,
    key,
    label: key,
    options: inputType === "select" ? [{ label: value, value }] : undefined,
    readOnlyReason,
    updatedAt: null,
    updatedById: null,
    value,
  };
}
