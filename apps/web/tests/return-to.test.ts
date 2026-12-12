import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import { containerIndexReturnHref } from "../src/components/containers/container-index-flow";
import { enMessages } from "../src/lib/i18n/locales/en";
import { zhMessages } from "../src/lib/i18n/locales/zh";
import {
  RETURN_TO_MAX_LENGTH,
  resolveReturnTo,
  withReturnTo,
} from "../src/lib/return-to";

test("resolveReturnTo keeps the exact parent path with its query", () => {
  for (const value of [
    "/imports",
    "/imports?page=2",
    "/imports?page=2&status=FAILED",
    "/imports?name=100%25%20%E6%9F%9C",
  ]) {
    assert.equal(resolveReturnTo(value, "/imports"), value);
  }
  assert.equal(resolveReturnTo(["/pod?page=2", "/pod"], "/pod"), "/pod?page=2");
});

test("resolveReturnTo falls back for external, other-page, oversized and undecodable values", () => {
  for (const value of [
    undefined,
    "",
    [],
    "https://evil.example/",
    "https://evil.example/imports?page=2",
    "//evil.example",
    "//evil.example/imports",
    "/\\evil.example",
    "javascript:alert(1)",
    "imports?page=2",
    " /imports?page=2",
    "/imports/new",
    "/imports/",
    "/imports/../admin",
    "/imports#top",
    "/imports?page=2#top",
    "/containers?x=1",
    "/imports?page=%E0%A4%A",
    "/imports?page=�",
    "/imports?page=2\n",
    `/imports?q=${"a".repeat(RETURN_TO_MAX_LENGTH)}`,
  ]) {
    assert.equal(resolveReturnTo(value, "/imports"), "/imports", JSON.stringify(value));
  }
});

test("withReturnTo adds list state only when there is some", () => {
  assert.equal(withReturnTo("/imports/a", "/imports"), "/imports/a");
  assert.equal(
    withReturnTo("/imports/a", "/imports?parseStatus=ERROR&from=dashboard"),
    "/imports/a?returnTo=%2Fimports%3FparseStatus%3DERROR%26from%3Ddashboard",
  );
  assert.equal(
    withReturnTo("/containers/a?fileId=1", "/containers?sort=status"),
    "/containers/a?fileId=1&returnTo=%2Fcontainers%3Fsort%3Dstatus",
  );
  assert.equal(
    withReturnTo("/imports/a", `/imports?q=${"a".repeat(RETURN_TO_MAX_LENGTH)}`),
    "/imports/a",
  );
});

test("a list state survives the round trip through the detail URL", () => {
  const list = `/pod?${new URLSearchParams({ containerNo: "A&B 100%+柜", page: "2" })}`;
  const detail = new URL(withReturnTo("/pod/a", list), "http://web.test");
  assert.equal(resolveReturnTo(detail.searchParams.get("returnTo") ?? undefined, "/pod"), list);
});

test("container list return href is bare for the default state only", () => {
  assert.equal(
    containerIndexReturnHref({ direction: "desc", sort: "createdAt" }),
    "/containers",
  );
  assert.equal(
    containerIndexReturnHref({ direction: "asc", sort: "createdAt" }),
    "/containers?sort=createdAt&direction=asc",
  );
  assert.equal(
    containerIndexReturnHref({
      consolidated: "true",
      containerNo: "AB12",
      direction: "desc",
      sort: "createdAt",
    }),
    "/containers?containerNo=AB12&consolidated=true&sort=createdAt&direction=desc",
  );
});

test("back links use fixed parents, never browser history, and localized labels", () => {
  const pages: Array<[string, string]> = [
    ["src/app/imports/[id]/page.tsx", "Back to imports"],
    ["src/app/imports/new/page.tsx", "Back to imports"],
    ["src/app/containers/[id]/page.tsx", "i18n.containers.backToList"],
    ["src/app/parser-profiles/[id]/page.tsx", "i18n.parserProfiles.back"],
    ["src/app/parser-profiles/[id]/review/page.tsx", "i18n.parserProfiles.backToDetail"],
    ["src/app/pod/[id]/page.tsx", "i18n.pod.backToList"],
    ["src/app/pod/new/page.tsx", "i18n.pod.backToList"],
    ["src/app/pod/[id]/edit/page.tsx", "i18n.pod.backToDetail"],
  ];
  for (const [file, key] of pages) {
    const source = fs.readFileSync(path.join(process.cwd(), file), "utf8");
    assert.ok(source.includes(`"${key}"`), `${file} must use ${key}`);
    const messageKey = key as keyof typeof enMessages;
    assert.ok(enMessages[messageKey]);
    assert.ok(zhMessages[messageKey]);
    assert.notEqual(enMessages[messageKey], zhMessages[messageKey]);
  }
  const backLink = fs.readFileSync(
    path.join(process.cwd(), "src/components/layout/back-link.tsx"),
    "utf8",
  );
  assert.match(backLink, /aria-hidden="true"/);
  assert.doesNotMatch(backLink, /<button|router\.back|history\.back/);
});
