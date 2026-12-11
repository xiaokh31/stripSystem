import Link from "next/link";
import type { Locale } from "@/lib/i18n/catalog";
import { createTranslator } from "@/lib/i18n/translator";

export type PodSection = "documents" | "warehouses";

/** POD menu sub-items: the POD list (archive) and the Warehouse List. */
export function PodSubnav({
  active,
  locale,
  showDocuments,
  showWarehouses,
}: {
  active: PodSection;
  locale: Locale;
  showDocuments: boolean;
  showWarehouses: boolean;
}) {
  const { t } = createTranslator(locale);
  const items = [
    showDocuments
      ? { href: "/pod", key: "documents" as const, label: t("i18n.pod.nav.documents") }
      : null,
    showWarehouses
      ? { href: "/pod/warehouses", key: "warehouses" as const, label: t("i18n.pod.warehouseList.title") }
      : null,
  ].filter((item) => item !== null);
  if (items.length < 2) return null;
  return (
    <nav aria-label={t("i18n.pod.nav.label")} className="flex flex-wrap gap-2" data-pod-subnav="true">
      {items.map((item) => (
        <Link
          aria-current={item.key === active ? "page" : undefined}
          className={
            item.key === active
              ? "inline-flex min-h-10 items-center border border-teal-700 bg-teal-700 px-4 text-sm font-semibold text-white"
              : "inline-flex min-h-10 items-center border border-zinc-300 bg-white px-4 text-sm font-semibold text-zinc-950 hover:bg-zinc-50"
          }
          href={item.href}
          key={item.key}
        >
          {item.label}
        </Link>
      ))}
    </nav>
  );
}

/** Shown when a POD URL is opened without the needed permission. */
export function PodForbidden({ locale }: { locale: Locale }) {
  const { t } = createTranslator(locale);
  return (
    <main className="office-main-content flex flex-1 flex-col gap-4 py-6" data-pod-forbidden="403">
      <section className="border border-amber-300 bg-amber-50 p-5 shadow-sm" role="alert">
        <p className="font-data text-sm font-semibold text-amber-900" data-i18n-ignore="true">
          403
        </p>
        <h1 className="mt-2 text-xl font-semibold text-zinc-950">{t("Permission denied")}</h1>
        <p className="mt-2 text-sm text-zinc-700">{t("i18n.pod.forbiddenDescription")}</p>
        <Link
          className="mt-4 inline-flex min-h-10 items-center border border-teal-700 bg-teal-700 px-4 text-sm font-semibold text-white hover:bg-teal-800"
          href="/"
        >
          {t("Go to dashboard")}
        </Link>
      </section>
    </main>
  );
}

/** Shown when the POD API could not be read (not found or another failure). */
export function PodLoadFailed({
  code,
  locale,
  messageKey,
}: {
  code: string;
  locale: Locale;
  messageKey: Parameters<ReturnType<typeof createTranslator>["t"]>[0];
}) {
  const { t } = createTranslator(locale);
  return (
    <section className="border border-red-200 bg-red-50 p-5 text-red-950 shadow-sm" role="alert">
      <h2 className="text-base font-semibold">{t("i18n.pod.loadFailed")}</h2>
      <p className="mt-2 text-sm">{t(messageKey)}</p>
      <p className="mt-2 text-xs font-semibold uppercase" data-i18n-ignore="true">
        {code}
      </p>
    </section>
  );
}
