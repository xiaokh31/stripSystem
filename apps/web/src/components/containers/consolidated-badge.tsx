import { containerConsolidationBadge } from "@/components/containers/container-index-flow";
import type { Locale } from "@/lib/i18n/catalog";
import { createTranslator } from "@/lib/i18n/translator";

/** FILE-UPLOAD-03: "Consolidated" / "拼柜" badge; renders nothing otherwise. */
export function ConsolidatedBadge({
  isConsolidated,
  locale,
  source,
}: {
  isConsolidated?: boolean;
  locale: Locale;
  source?: string | null;
}) {
  const badge = containerConsolidationBadge(isConsolidated, source);
  if (!badge) return null;
  const { t } = createTranslator(locale);
  const title = badge.sourceKey
    ? `${t(badge.titleKey)} ${t(badge.sourceKey)}`
    : t(badge.titleKey);
  return (
    <span
      className="inline-flex min-h-6 items-center rounded border border-indigo-200 bg-indigo-50 px-2 text-xs font-semibold text-indigo-800"
      data-testid="container-consolidated-badge"
      title={title}
    >
      {t(badge.labelKey)}
    </span>
  );
}
