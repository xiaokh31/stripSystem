import { BackLink } from "@/components/layout/back-link";
import { PodComposer } from "@/components/pod/pod-composer";
import { PodForbidden, PodSubnav } from "@/components/pod/pod-page-chrome";
import { listFulfillmentCenters, type FulfillmentCenterResponse } from "@/lib/api-client";
import { getServerLocale } from "@/lib/i18n/server";
import { createTranslator } from "@/lib/i18n/translator";
import { canReadPodWarehouses, podDocumentAbilities } from "@/lib/permissions";
import { resolveReturnTo } from "@/lib/return-to";
import { getServerApiOptions, getServerCurrentUser } from "@/lib/server-auth";

export const dynamic = "force-dynamic";

export default async function NewPodPage({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const [locale, currentUser, { returnTo }] = await Promise.all([
    getServerLocale(),
    getServerCurrentUser(),
    searchParams,
  ]);
  const { t } = createTranslator(locale);
  const abilities = podDocumentAbilities(currentUser);
  if (!abilities.create) return <PodForbidden locale={locale} />;

  let fcs: FulfillmentCenterResponse[] = [];
  try {
    fcs = (await listFulfillmentCenters({ status: "active" }, await getServerApiOptions())).items;
  } catch {
    fcs = [];
  }

  return (
    <main className="office-main-content flex flex-1 flex-col gap-4 py-6" data-pod-new-page="true">
      <PodSubnav
        active="documents"
        locale={locale}
        showDocuments={abilities.read}
        showWarehouses={canReadPodWarehouses(currentUser)}
      />
      <BackLink href={resolveReturnTo(returnTo, "/pod")} label={t("i18n.pod.backToList")} />
      <section className="border border-zinc-200 bg-white p-5 shadow-sm">
        <p className="text-sm font-semibold uppercase text-teal-700">{t("POD")}</p>
        <h1 className="mt-2 text-2xl font-semibold text-zinc-950">{t("i18n.pod.composer.newTitle")}</h1>
        <p className="mt-3 max-w-3xl text-sm leading-6 text-zinc-600">
          {t("i18n.pod.composer.newDescription")}
        </p>
      </section>
      <PodComposer
        fulfillmentCenters={fcs
          .filter((fc) => fc.active)
          .map((fc) => ({ id: fc.id, code: fc.code, printAddress: fc.printAddress }))}
        seed={null}
      />
    </main>
  );
}
