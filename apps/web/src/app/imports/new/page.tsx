import { ImportUploadForm } from "@/components/imports/import-upload-form";
import { BackLink } from "@/components/layout/back-link";
import { getServerLocale } from "@/lib/i18n/server";
import { createTranslator } from "@/lib/i18n/translator";
import { resolveReturnTo } from "@/lib/return-to";

export default async function NewImportPage({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const { returnTo } = await searchParams;
  const locale = await getServerLocale();
  const { t } = createTranslator(locale);

  return (
    <main className="office-main-content flex flex-1 flex-col gap-4 py-6">
      <BackLink
        href={resolveReturnTo(returnTo, "/imports")}
        label={t("Back to imports")}
      />
      <section className="border border-zinc-200 bg-white p-5 shadow-sm">
        <p className="text-sm font-semibold uppercase text-teal-700">
          {t("New import")}
        </p>
        <h1 className="mt-2 text-2xl font-semibold text-zinc-950">
          {t("Upload unloading Excel files")}
        </h1>
        <p className="mt-3 max-w-3xl text-sm leading-6 text-zinc-600">
          {t(
            "Select one or more real .xlsx or .xls unloading files. Uploads are sent to the API and duplicate SHA-256 responses are shown per file.",
          )}
        </p>
      </section>
      <ImportUploadForm />
    </main>
  );
}
