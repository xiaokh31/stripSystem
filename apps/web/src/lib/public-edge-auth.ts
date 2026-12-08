// Public edge (Cloudflare Access) identity classification for browser API
// calls. Access is a second identity gate in front of the whole public
// hostname. When its session is missing or expired it never forwards the
// request to Bestar:
//
// - a request carrying `X-Requested-With: XMLHttpRequest` with an expired
//   session gets a 401 that is not a Bestar JSON error envelope;
// - any other request is redirected (302) to the team-domain login page on a
//   different origin. `fetch(..., { redirect: "manual" })` exposes that as an
//   `opaqueredirect` response instead of a CORS TypeError.
//
// Both become the stable code PUBLIC_EDGE_AUTH_REQUIRED, which the UI shows
// as "sign in again" instead of a network failure. This module never reads or
// stores any Access cookie or token.

export const PUBLIC_EDGE_AUTH_REQUIRED = "PUBLIC_EDGE_AUTH_REQUIRED";
export const PUBLIC_EDGE_AUTH_EVENT = "bestar:public-edge-auth-required";
export const AJAX_REQUEST_HEADER = "X-Requested-With";
export const AJAX_REQUEST_HEADER_VALUE = "XMLHttpRequest";

export interface EdgeAuthResponseLike {
  headers: { get(name: string): string | null };
  status: number;
  type?: string;
  clone?: () => { text(): Promise<string> };
  text?: () => Promise<string>;
}

/**
 * True when a browser API call targets the page's own origin, which is the
 * only case the public edge protects with the same Access session as the
 * page. Cross-origin API bases (development only) keep the old behaviour.
 */
export function isBrowserSameOriginApi(baseUrl: string): boolean {
  if (typeof window === "undefined") return false;
  if (baseUrl.startsWith("/")) return true;
  try {
    return new URL(baseUrl).origin === window.location.origin;
  } catch {
    return false;
  }
}

/** A 3xx seen with `redirect: "manual"` never comes from the Bestar API. */
export function isEdgeRedirectResponse(response: {
  status: number;
  type?: string;
}): boolean {
  return (
    response.type === "opaqueredirect" ||
    (response.status >= 300 && response.status < 400)
  );
}

/** Bestar API errors are always a JSON envelope with a string `code`. */
export function isBestarErrorEnvelope(
  contentType: string,
  bodyText: string,
): boolean {
  if (!contentType.toLowerCase().includes("application/json")) return false;
  try {
    const parsed = JSON.parse(bodyText) as unknown;
    return (
      parsed !== null &&
      typeof parsed === "object" &&
      typeof (parsed as Record<string, unknown>).code === "string"
    );
  } catch {
    return false;
  }
}

export async function isPublicEdgeAuthResponse(
  response: EdgeAuthResponseLike,
): Promise<boolean> {
  if (isEdgeRedirectResponse(response)) return true;
  if (response.status !== 401) return false;
  const reader = response.clone ? response.clone() : response;
  const bodyText = reader.text ? await reader.text().catch(() => "") : "";
  return !isBestarErrorEnvelope(
    response.headers.get("content-type") ?? "",
    bodyText,
  );
}

export function notifyPublicEdgeAuthRequired(): void {
  if (typeof window === "undefined" || typeof window.dispatchEvent !== "function") {
    return;
  }
  window.dispatchEvent(new Event(PUBLIC_EDGE_AUTH_EVENT));
}

export function isPublicEdgeAuthCode(code: string): boolean {
  return code === PUBLIC_EDGE_AUTH_REQUIRED;
}
