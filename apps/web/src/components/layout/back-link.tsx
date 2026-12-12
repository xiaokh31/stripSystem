import Link from "next/link";

/**
 * WEB-OPS-12: "← Back to …" above a page title. `href` is a fixed parent page
 * (optionally with validated list state); `label` is already localized.
 */
export function BackLink({ href, label }: { href: string; label: string }) {
  return (
    <Link
      className="inline-flex min-h-9 w-fit max-w-full items-center gap-2 text-sm font-semibold text-teal-700 underline underline-offset-4 hover:text-teal-900"
      data-back-link="true"
      href={href}
    >
      <span aria-hidden="true">←</span>
      <span>{label}</span>
    </Link>
  );
}
