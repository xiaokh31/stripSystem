import { NextResponse, type NextRequest } from "next/server";
import { getApiBaseUrl } from "@/lib/api-client";
import { getRequestApiAuthHeaders } from "@/lib/server-auth";

/**
 * Streams the stored PDF or Excel bytes of one POD revision. The API checks
 * `pod.document.read` and records the download in the POD audit trail.
 */
export async function GET(
  request: NextRequest,
  {
    params,
  }: {
    params: Promise<{ id: string; revisionNo: string; kind: string }>;
  },
) {
  const authHeaders = getRequestApiAuthHeaders(request);
  if (!authHeaders) {
    return NextResponse.json(
      { code: "UNAUTHENTICATED", message: "Sign in first.", details: {} },
      { status: 401 },
    );
  }

  const { id, revisionNo, kind } = await params;
  if ((kind !== "pdf" && kind !== "xlsx") || !/^[1-9]\d{0,5}$/.test(revisionNo)) {
    return NextResponse.json(
      { code: "NOT_FOUND", message: "Unknown POD file.", details: {} },
      { status: 404 },
    );
  }

  const upstream = await fetch(
    `${getApiBaseUrl()}/pod-documents/${encodeURIComponent(id)}/revisions/${revisionNo}/${kind}`,
    { cache: "no-store", headers: authHeaders },
  );

  const headers = new Headers();
  for (const key of ["content-disposition", "content-length", "content-type"]) {
    const value = upstream.headers.get(key);
    if (value) headers.set(key, value);
  }
  headers.set("cache-control", "no-store");
  return new Response(upstream.body, {
    headers,
    status: upstream.status,
    statusText: upstream.statusText,
  });
}
