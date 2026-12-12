export const RETURN_TO_PARAM = "returnTo";
export const RETURN_TO_MAX_LENGTH = 1024;

/**
 * WEB-OPS-12: where a detail page goes back to. The request value is used only
 * when its path is exactly `parentPath` (so it can add list filters, sort and
 * page, but can never choose another page or host). Anything else falls back
 * to `parentPath`. `value` is the already decoded search parameter.
 */
export function resolveReturnTo(
  value: string | string[] | undefined,
  parentPath: string,
): string {
  const candidate = Array.isArray(value) ? value[0] : value;
  if (!candidate || candidate.length > RETURN_TO_MAX_LENGTH) return parentPath;
  if (candidate.split("?", 1)[0] !== parentPath) return parentPath;
  // No fragment, control character or replacement character (failed decoding).
  if (/[#\u0000-\u001f\u007f�]/.test(candidate)) return parentPath;
  try {
    decodeURIComponent(candidate);
  } catch {
    return parentPath;
  }
  return candidate;
}

/** Adds the list state to a child-page link; a list without state adds nothing. */
export function withReturnTo(href: string, listHref: string): string {
  if (!listHref.includes("?") || listHref.length > RETURN_TO_MAX_LENGTH) {
    return href;
  }
  const separator = href.includes("?") ? "&" : "?";
  return `${href}${separator}${RETURN_TO_PARAM}=${encodeURIComponent(listHref)}`;
}
