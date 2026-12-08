import test from "node:test";
import assert from "node:assert/strict";
import { ApiClientError, createApiClient } from "../src/lib/api-client";
import { BROWSER_CSRF_COOKIE_NAME } from "../src/lib/auth-token";
import {
  isBestarErrorEnvelope,
  isPublicEdgeAuthResponse,
  PUBLIC_EDGE_AUTH_EVENT,
  PUBLIC_EDGE_AUTH_REQUIRED,
} from "../src/lib/public-edge-auth";
import {
  isOfflineScanAuthError,
  isPublicEdgeAuthError,
  markOfflineScanAwaitingEdgeAuth,
  offlineScanErrorMessage,
  publicEdgeAuthNotice,
  shouldQueueOfflineScan,
  syncableOfflineScans,
  type OfflineScanQueueItem,
} from "../src/components/mobile/offline-scan-queue";
import { scanErrorNotice } from "../src/components/mobile/load-job-flow";

interface RecordedRequest {
  redirect?: RequestRedirect;
  requestedWith: string | null;
  url: string;
}

async function withBrowser<T>(
  run: (events: string[]) => Promise<T>,
  origin = "https://warehouse.example.test",
): Promise<T> {
  const documentDescriptor = Object.getOwnPropertyDescriptor(globalThis, "document");
  const windowDescriptor = Object.getOwnPropertyDescriptor(globalThis, "window");
  const events: string[] = [];
  Object.defineProperty(globalThis, "document", {
    configurable: true,
    value: { cookie: `${BROWSER_CSRF_COOKIE_NAME}=csrf-value` },
  });
  Object.defineProperty(globalThis, "window", {
    configurable: true,
    value: {
      dispatchEvent: (event: Event) => {
        events.push(event.type);
        return true;
      },
      fetch,
      location: { origin },
    },
  });
  try {
    return await run(events);
  } finally {
    if (documentDescriptor) Object.defineProperty(globalThis, "document", documentDescriptor);
    else delete (globalThis as Record<string, unknown>).document;
    if (windowDescriptor) Object.defineProperty(globalThis, "window", windowDescriptor);
    else delete (globalThis as Record<string, unknown>).window;
  }
}

function recordingFetcher(
  respond: (request: RecordedRequest) => Response | Promise<Response>,
  requests: RecordedRequest[],
): typeof fetch {
  return async (input, init) => {
    const request = {
      redirect: init?.redirect,
      requestedWith: new Headers(init?.headers).get("X-Requested-With"),
      url: String(input),
    };
    requests.push(request);
    return respond(request);
  };
}

function opaqueRedirect(): Response {
  // What a browser returns for fetch(..., { redirect: "manual" }) when the
  // edge redirects to its cross-origin login page.
  return {
    headers: new Headers(),
    ok: false,
    status: 0,
    statusText: "",
    type: "opaqueredirect",
  } as unknown as Response;
}

async function captureError(promise: Promise<unknown>): Promise<ApiClientError> {
  try {
    await promise;
  } catch (error) {
    assert.ok(error instanceof ApiClientError, "expected ApiClientError");
    return error;
  }
  assert.fail("expected the request to fail");
}

test("same-origin browser API calls are marked AJAX and do not follow edge redirects", async () => {
  await withBrowser(async () => {
    const requests: RecordedRequest[] = [];
    const fetcher = recordingFetcher(() => Response.json({ ok: true }), requests);
    await createApiClient({ baseUrl: "/api", fetcher }).get("/load-jobs");
    await createApiClient({ baseUrl: "https://warehouse.example.test/api", fetcher }).get("/load-jobs");
    assert.deepEqual(
      requests.map(({ redirect, requestedWith }) => ({ redirect, requestedWith })),
      [
        { redirect: "manual", requestedWith: "XMLHttpRequest" },
        { redirect: "manual", requestedWith: "XMLHttpRequest" },
      ],
    );
  });
});

test("cross-origin and server-side API calls keep the previous request shape", async () => {
  const requests: RecordedRequest[] = [];
  const fetcher = recordingFetcher(() => Response.json({ ok: true }), requests);
  await createApiClient({ baseUrl: "http://api:4000/api", fetcher }).get("/load-jobs");
  await withBrowser(async () => {
    await createApiClient({ baseUrl: "https://api.other.test/api", fetcher }).get("/load-jobs");
  });
  assert.deepEqual(
    requests.map(({ redirect, requestedWith }) => ({ redirect, requestedWith })),
    [
      { redirect: undefined, requestedWith: null },
      { redirect: undefined, requestedWith: null },
    ],
  );
});

test("an expired Access session (non-Bestar 401) is PUBLIC_EDGE_AUTH_REQUIRED without a Bestar refresh", async () => {
  await withBrowser(async (events) => {
    const requests: RecordedRequest[] = [];
    const fetcher = recordingFetcher(
      () => new Response("<html>Unauthorized</html>", { headers: { "content-type": "text/html" }, status: 401 }),
      requests,
    );
    const error = await captureError(
      createApiClient({ baseUrl: "/api", fetcher }).post("/load-jobs/job-1/scan", { qrPayload: "x" }),
    );
    assert.equal(error.code, PUBLIC_EDGE_AUTH_REQUIRED);
    assert.equal(error.status, 401);
    assert.equal(requests.length, 1, "no /auth/browser/refresh and no retry");
    assert.deepEqual(events, [PUBLIC_EDGE_AUTH_EVENT]);
    assert.equal(shouldQueueOfflineScan(error), true);
    assert.equal(isPublicEdgeAuthError(error), true);
    assert.equal(isOfflineScanAuthError(error), false);
  });
});

test("a missing Access session (cross-origin login redirect) is PUBLIC_EDGE_AUTH_REQUIRED", async () => {
  await withBrowser(async (events) => {
    const requests: RecordedRequest[] = [];
    const fetcher = recordingFetcher(() => opaqueRedirect(), requests);
    const error = await captureError(createApiClient({ baseUrl: "/api", fetcher }).get("/load-jobs/job-1"));
    assert.equal(error.code, PUBLIC_EDGE_AUTH_REQUIRED);
    assert.deepEqual(events, [PUBLIC_EDGE_AUTH_EVENT]);
  });
});

test("a Bestar 401 still runs the Bestar session refresh path", async () => {
  await withBrowser(async (events) => {
    const requests: RecordedRequest[] = [];
    const fetcher = recordingFetcher(
      () => Response.json({ code: "UNAUTHENTICATED", message: "Session expired." }, { status: 401 }),
      requests,
    );
    const error = await captureError(createApiClient({ baseUrl: "/api", fetcher }).get("/auth/me"));
    assert.equal(error.code, "UNAUTHENTICATED");
    assert.deepEqual(
      requests.map((request) => new URL(request.url, "https://warehouse.example.test").pathname),
      ["/api/auth/me", "/api/auth/browser/refresh"],
    );
    assert.deepEqual(events, []);
    assert.equal(shouldQueueOfflineScan(error), false);
    assert.equal(isOfflineScanAuthError(error), true);
  });
});

test("a real network failure is still API_NETWORK_ERROR and queues offline", async () => {
  await withBrowser(async (events) => {
    const fetcher: typeof fetch = async () => {
      throw new TypeError("Failed to fetch");
    };
    const error = await captureError(
      createApiClient({ baseUrl: "/api", fetcher }).post("/load-jobs/job-1/scan", { qrPayload: "x" }),
    );
    assert.equal(error.code, "API_NETWORK_ERROR");
    assert.deepEqual(events, []);
    assert.equal(shouldQueueOfflineScan(error), true);
    assert.equal(isPublicEdgeAuthError(error), false);
    assert.equal(offlineScanErrorMessage(error), "The scanner could not reach the API.");
  });
});

test("edge response classification only accepts the Bestar JSON envelope as a Bestar 401", async () => {
  assert.equal(isBestarErrorEnvelope("application/json; charset=utf-8", '{"code":"UNAUTHENTICATED","message":"x"}'), true);
  assert.equal(isBestarErrorEnvelope("application/json", '{"error":"unauthorized"}'), false);
  assert.equal(isBestarErrorEnvelope("text/html", '{"code":"X","message":"y"}'), false);
  assert.equal(isBestarErrorEnvelope("application/json", '{"code":"UNAUTHENTICATED"}'), true);
  assert.equal(isBestarErrorEnvelope("application/json", "not json"), false);
  assert.equal(await isPublicEdgeAuthResponse(new Response("", { status: 401 })), true);
  assert.equal(await isPublicEdgeAuthResponse(new Response(null, { headers: { location: "/x" }, status: 302 })), true);
  assert.equal(await isPublicEdgeAuthResponse(Response.json({ code: "UNAUTHENTICATED", message: "x" }, { status: 401 })), false);
  assert.equal(await isPublicEdgeAuthResponse(Response.json({ code: "FORBIDDEN", message: "x" }, { status: 403 })), false);
});

test("edge-auth sync interruption keeps the item pending and replayable", () => {
  const items: OfflineScanQueueItem[] = [
    { deviceId: "d", lastError: null, loadJobId: "job", localId: "a", qrPayload: "A", scannedAt: "2026-12-08T00:00:00.000Z", syncStatus: "synced" },
    { deviceId: "d", lastError: null, loadJobId: "job", localId: "b", qrPayload: "B", scannedAt: "2026-12-08T00:00:01.000Z", syncStatus: "pending" },
    { deviceId: "d", lastError: null, loadJobId: "job", localId: "c", qrPayload: "C", scannedAt: "2026-12-08T00:00:02.000Z", syncStatus: "pending" },
  ];
  const next = markOfflineScanAwaitingEdgeAuth(items, "b");
  assert.equal(next[1]?.syncStatus, "pending");
  assert.equal(next[1]?.lastError, PUBLIC_EDGE_AUTH_REQUIRED);
  assert.deepEqual(syncableOfflineScans(next).map((item) => item.localId), ["b", "c"]);
});

test("edge-auth prompts are localized, single-language and never show the code", () => {
  const edgeError = new ApiClientError({ code: PUBLIC_EDGE_AUTH_REQUIRED, message: "edge", status: 401 });
  const cases = {
    en: {
      queueError: "Identity check expired. Sign in again before syncing; pending scans remain on this device and inventory was not changed.",
      scanTitle: "Scan saved: identity check required",
      syncTitle: "Sync paused: identity check required",
      noticeTitle: "Identity check expired",
    },
    "zh-CN": {
      queueError: "身份验证已过期。同步前请重新登录；待同步扫码仍保留在本设备，库存未改变。",
      scanTitle: "扫码已保存，需重新登录身份验证",
      syncTitle: "同步已暂停，需重新登录身份验证",
      noticeTitle: "身份验证已过期",
    },
  } as const;
  for (const [locale, expected] of Object.entries(cases) as Array<[keyof typeof cases, (typeof cases)[keyof typeof cases]]>) {
    assert.equal(offlineScanErrorMessage(edgeError, locale), expected.queueError);
    assert.equal(offlineScanErrorMessage(PUBLIC_EDGE_AUTH_REQUIRED, locale), expected.queueError);
    const scan = publicEdgeAuthNotice("scan", locale);
    const sync = publicEdgeAuthNotice("sync", locale);
    const notice = scanErrorNotice(edgeError, locale);
    assert.equal(scan.title, expected.scanTitle);
    assert.equal(sync.title, expected.syncTitle);
    assert.equal(notice.title, expected.noticeTitle);
    for (const shown of [scan, sync, notice]) {
      assert.equal(shown.code, null);
      assert.equal(shown.action, "edge-sign-in");
      assert.doesNotMatch(`${shown.title} ${shown.message}`, /PUBLIC_EDGE_AUTH_REQUIRED|CF_Authorization|cloudflare/i);
      if (locale === "en") assert.doesNotMatch(`${shown.title}${shown.message}`, /[一-鿿]/);
      else assert.doesNotMatch(`${shown.title}${shown.message}`, /\b(Identity|scan|Sign)\b/);
    }
  }
});
