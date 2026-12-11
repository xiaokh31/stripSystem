import test from "node:test";
import assert from "node:assert/strict";
import {
  canTriggerParse,
  containerLinks,
  formatDateTime,
  issueList,
  manualReportHref,
  shouldOfferManualReportEntry,
  statusTone,
} from "../src/components/imports/import-detail-flow";

test("parse action is disabled only while parsing", () => {
  assert.equal(canTriggerParse("NOT_PARSED"), true);
  assert.equal(canTriggerParse("ERROR"), true);
  assert.equal(canTriggerParse("PARSING"), false);
});

test("parse status maps to visible tones", () => {
  assert.equal(statusTone("PARSED"), "emerald");
  assert.equal(statusTone("WARNING"), "emerald");
  assert.equal(statusTone("PARSING"), "amber");
  assert.equal(statusTone("ERROR"), "red");
  assert.equal(statusTone("NOT_PARSED"), "zinc");
});

test("parsed containers produce detail links", () => {
  const links = containerLinks([
    {
      id: "container-1",
      containerNo: "CSNU8877228",
      status: "PARSED",
    },
  ]);

  assert.deepEqual(links, [
    {
      href: "/containers/container-1",
      label: "CSNU8877228 · Parsed",
    },
  ]);
  assert.deepEqual(
    containerLinks(
      [
        {
          id: "container-1",
          containerNo: "CSNU8877228",
          status: "PARSED",
        },
      ],
      "zh-CN",
    ),
    [
      {
        href: "/containers/container-1",
        label: "CSNU8877228 · 已解析",
      },
    ],
  );
});

test("manual report fallback panel appears after parse failure or empty parsed result", () => {
  assert.equal(
    shouldOfferManualReportEntry({
      parseResult: null,
      parseStatus: "NOT_PARSED",
    }),
    false,
  );
  assert.equal(
    shouldOfferManualReportEntry({
      parseResult: null,
      parseStatus: "ERROR",
    }),
    true,
  );
  assert.equal(
    shouldOfferManualReportEntry({
      parseResult: { containers: [] },
      parseStatus: "WARNING",
    }),
    true,
  );
  assert.equal(
    shouldOfferManualReportEntry({
      parseResult: {
        containers: [
          { id: "container-1", containerNo: "CSNU8877228", status: "PARSED" },
        ],
      },
      parseStatus: "WARNING",
    }),
    false,
  );
});

test("manual report link carries the source import id", () => {
  assert.equal(
    manualReportHref("import 1/2"),
    "/containers/new?fromImport=import%201%2F2",
  );
});

test("import timestamps are formatted in dynamic Edmonton daylight time", () => {
  assert.equal(
    formatDateTime("2026-06-27T21:05:09.000Z"),
    "2026-06-27 15:05:09 MDT",
  );
});

test("import timestamps are formatted in dynamic Edmonton standard time", () => {
  assert.equal(
    formatDateTime("2026-01-27T21:05:09.000Z"),
    "2026-01-27 14:05:09 MST",
  );
  assert.equal(formatDateTime("not-a-date"), "not-a-date");
});

test("import timestamps stay on MDT (UTC-6) from November 2026", () => {
  assert.equal(
    formatDateTime("2026-12-04T21:05:09.000Z"),
    "2026-12-04 15:05:09 MDT",
  );
});

test("issue lists map stable parser codes and hide unrecognized raw payload text", () => {
  assert.deepEqual(
    issueList([
      {
        code: "MISSING_CONTAINER_NO",
        field: "containerNo",
        message: "Worker parsed the file without a container number.",
      },
      "plain warning",
    ]),
    ["Container number is missing.", "Parser issue details are unavailable."],
  );
  assert.deepEqual(
    issueList(
      [
        {
          code: "MISSING_CONTAINER_NO",
          field: "containerNo",
          message: "Worker parsed the file without a container number.",
        },
      ],
      "zh-CN",
    ),
    ["柜号缺失。"],
  );
});

test("AMZ-POD-01 line shipment warning codes map to one language per locale", async () => {
  const { issueList: containerIssueList } = await import(
    "../src/components/containers/container-detail-flow"
  );
  const { parserReviewIssueKey } = await import(
    "../src/components/parser-profiles/parser-profile-review-labels"
  );
  const { LOCALE_MESSAGES } = await import("../src/lib/i18n/catalog");
  const codes = [
    "FBA_MISSING",
    "FBA_MULTIPLE_IN_CELL",
    "FBA_TEXT_TRIMMED",
    "FBA_FORMAT_INVALID",
    "REFERENCE_MISSING",
    "WEIGHT_MISSING",
    "WEIGHT_INVALID",
  ];
  const issues = codes.map((code) => ({
    code,
    message: "",
    row_number: 7,
    field: "fbaShipmentId",
  }));

  for (const list of [issueList, containerIssueList]) {
    const english = list(issues, "en");
    const chinese = list(issues, "zh-CN");
    assert.equal(new Set(english).size, codes.length);
    assert.equal(new Set(chinese).size, codes.length);
    for (const text of english) {
      assert.notEqual(text, "Parser issue details are unavailable.");
      assert.doesNotMatch(text, /[㐀-鿿]/u);
    }
    for (const text of chinese) {
      assert.match(text, /[㐀-鿿]/u);
    }
  }
  for (const code of codes) {
    const key = parserReviewIssueKey(code);
    assert.notEqual(key, "i18n.parserReview.issue.other");
    assert.ok(LOCALE_MESSAGES.en[key]);
    assert.ok(LOCALE_MESSAGES["zh-CN"][key]);
  }
});

test("FILE-UPLOAD-03 container-marker and multi-sheet codes map to one language per locale", async () => {
  const { issueList: containerIssueList } = await import(
    "../src/components/containers/container-detail-flow"
  );
  const { parserReviewIssueKey } = await import(
    "../src/components/parser-profiles/parser-profile-review-labels"
  );
  const { LOCALE_MESSAGES } = await import("../src/lib/i18n/catalog");
  const codes = [
    "CONTAINER_NO_FILENAME_MISMATCH",
    "CONTAINER_NO_SUFFIX_UNKNOWN",
    "SUMMARY_ROW_TOTAL_MISMATCH",
    "REFERENCE_MULTIPLE_IN_CELL",
    "MAPPING_SHEET_HEADER_MISMATCH",
    "MAPPING_CONTAINER_CONFLICT",
  ];
  const issues = codes.map((code) => ({ code, message: code }));

  for (const list of [issueList, containerIssueList]) {
    const english = list(issues, "en");
    const chinese = list(issues, "zh-CN");
    assert.equal(new Set(english).size, codes.length);
    assert.equal(new Set(chinese).size, codes.length);
    for (const text of english) {
      assert.notEqual(text, "Parser issue details are unavailable.");
      assert.doesNotMatch(text, /[㐀-鿿]/u);
      assert.doesNotMatch(text, /^[A-Z_]+$/);
    }
    for (const text of chinese) {
      assert.match(text, /[㐀-鿿]/u);
    }
  }
  for (const code of codes) {
    const key = parserReviewIssueKey(code);
    assert.notEqual(key, "i18n.parserReview.issue.other");
    assert.ok(LOCALE_MESSAGES.en[key]);
    assert.ok(LOCALE_MESSAGES["zh-CN"][key]);
  }
});
