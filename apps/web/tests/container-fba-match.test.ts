import assert from "node:assert/strict";
import test from "node:test";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { ContainerFbaMatchDetail } from "../src/components/containers/container-fba-match";
import {
  FBA_MATCH_DISPLAY_LIMIT,
  fbaHighlightSegments,
  fbaMatchView,
  type ContainerSuggestion,
} from "../src/components/containers/container-combobox-flow";

const fbaHit: ContainerSuggestion = {
  containerId: "container-1",
  containerNo: "TSTU0000001",
  matchedBy: ["FBA_SHIPMENT_ID"],
  matchedFbaShipmentCount: 5,
  matchedFbaShipmentIds: ["FBA19QX4ZK2M", "FBA20QX4ZK2M", "FBA21QX4ZK2M"],
};

test("a suggestion matched by FBA renders a second line with the matched FBA, the hit in bold, and the remaining count", () => {
  for (const [locale, prefix, more] of [
    ["en", "FBA No.", "+2 more"],
    ["zh-CN", "FBA 号", "另 2 个"],
  ] as const) {
    const html = renderToStaticMarkup(
      createElement(ContainerFbaMatchDetail, {
        item: fbaHit,
        locale,
        query: " qx4 zk2m ",
      }),
    );
    assert.match(html, /data-container-fba-match="true"/);
    assert.ok(html.includes(prefix), `${locale} prefix`);
    assert.ok(html.includes(more), `${locale} more count`);
    assert.match(html, /FBA19<strong[^>]*>QX4ZK2M<\/strong>/);
    assert.equal(html.match(/<strong/g)?.length, 3);
    // The full value is the localized title of each (possibly truncated) value.
    assert.ok(html.includes('title="'));
    // One language at a time.
    if (locale === "en") assert.ok(!html.includes("FBA 号"));
    else assert.ok(!html.includes("FBA No."));
  }
});

test("a container-number-only suggestion renders no second line", () => {
  const numberOnly: ContainerSuggestion = {
    containerId: "c",
    containerNo: "AB12",
    matchedBy: ["CONTAINER_NO"],
    matchedFbaShipmentCount: 0,
    matchedFbaShipmentIds: [],
  };
  const inventoryItem: ContainerSuggestion = {
    containerId: "c",
    containerNo: "AB12",
  };
  const html = renderToStaticMarkup(
    createElement(ContainerFbaMatchDetail, {
      item: numberOnly,
      locale: "en",
      query: "ab12",
    }),
  );
  assert.equal(html, "");
  // Inventory suggestions carry no match fields at all.
  assert.equal(
    renderToStaticMarkup(
      createElement(ContainerFbaMatchDetail, {
        item: inventoryItem,
        locale: "en",
        query: "ab12",
      }),
    ),
    "",
  );
});

test("highlight segments ignore case and whitespace in both the value and the query", () => {
  assert.deepEqual(fbaHighlightSegments("FBA19QX4ZK2M", "qx4 zk"), [
    { highlighted: false, text: "FBA19" },
    { highlighted: true, text: "QX4ZK" },
    { highlighted: false, text: "2M" },
  ]);
  // A multi-FBA cell keeps its own spacing; the hit spans the space.
  assert.deepEqual(fbaHighlightSegments("FBA1 FBA2", "1fba"), [
    { highlighted: false, text: "FBA" },
    { highlighted: true, text: "1 FBA" },
    { highlighted: false, text: "2" },
  ]);
  assert.deepEqual(fbaHighlightSegments("FBA1", "zzzz"), [
    { highlighted: false, text: "FBA1" },
  ]);
});

test("the match view caps visible values and reports the remainder", () => {
  assert.equal(FBA_MATCH_DISPLAY_LIMIT, 3);
  assert.deepEqual(fbaMatchView(fbaHit), {
    moreCount: 2,
    values: fbaHit.matchedFbaShipmentIds,
  });
  assert.equal(
    fbaMatchView({ ...fbaHit, matchedBy: ["CONTAINER_NO"] }),
    null,
  );
});
