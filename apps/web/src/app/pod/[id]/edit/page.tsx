import { BackLink } from "@/components/layout/back-link";
import { PodComposer, type PodComposerEditSeed } from "@/components/pod/pod-composer";
import {
  composerContainerFromCandidates,
  composerContainerFromRevision,
  podErrorKey,
} from "@/components/pod/pod-flow";
import { PodForbidden, PodLoadFailed, PodSubnav } from "@/components/pod/pod-page-chrome";
import {
  ApiClientError,
  getPodCandidates,
  getPodDocument,
  listFulfillmentCenters,
  type FulfillmentCenterResponse,
  type PodDocumentDetail,
} from "@/lib/api-client";
import { getServerLocale } from "@/lib/i18n/server";
import { createTranslator } from "@/lib/i18n/translator";
import { canReadPodWarehouses, podDocumentAbilities } from "@/lib/permissions";
import { resolveReturnTo, withReturnTo } from "@/lib/return-to";
import { getServerApiOptions, getServerCurrentUser } from "@/lib/server-auth";

export const dynamic = "force-dynamic";

export default async function EditPodPage({
  params,
  searchParams,
}: {
  params: Promise<{ id: string }>;
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const [locale, currentUser, { id }, { returnTo }] = await Promise.all([
    getServerLocale(),
    getServerCurrentUser(),
    params,
    searchParams,
  ]);
  const { format, t } = createTranslator(locale);
  const abilities = podDocumentAbilities(currentUser);
  if (!abilities.update) return <PodForbidden locale={locale} />;

  const options = await getServerApiOptions();
  let detail: PodDocumentDetail | null = null;
  let errorCode = "";
  try {
    detail = await getPodDocument(id, options);
  } catch (error) {
    errorCode = error instanceof ApiClientError ? error.code : "POD_REQUEST_FAILED";
  }
  if (detail && detail.status !== "ACTIVE") errorCode = "POD_VOIDED";
  const revision = detail?.currentRevision ?? null;
  if (detail && !revision && !errorCode) errorCode = "POD_REVISION_NOT_FOUND";

  let seed: PodComposerEditSeed | null = null;
  let fcs: FulfillmentCenterResponse[] = [];
  if (detail && revision && !errorCode) {
    const fallbackContainerNos: string[] = [];
    const containers = await Promise.all(
      [...revision.containers]
        .sort((left, right) => left.position - right.position)
        .map(async (saved) => {
          try {
            const candidates = await getPodCandidates(
              {
                fulfillmentCenterId: detail.fulfillmentCenter.id,
                containerNo: saved.containerNo,
                excludePodDocumentId: detail.id,
              },
              options,
            );
            return composerContainerFromCandidates(candidates, saved);
          } catch {
            fallbackContainerNos.push(saved.containerNo);
            return composerContainerFromRevision(saved);
          }
        }),
    );
    try {
      fcs = (await listFulfillmentCenters({ status: "all" }, options)).items;
    } catch {
      fcs = [];
    }
    const fc = fcs.find((item) => item.id === detail.fulfillmentCenter.id);
    seed = {
      podId: detail.id,
      podNumber: detail.podNumber,
      revisionNo: revision.revisionNo,
      fulfillmentCenter: {
        id: detail.fulfillmentCenter.id,
        code: detail.fulfillmentCenter.code,
        printAddress: fc?.printAddress ?? revision.fulfillmentCenterSnapshot.address,
      },
      isaId: revision.isaId,
      appointmentAt: revision.appointmentAt,
      deliveryDateText: revision.deliveryDateText,
      deliveryDateTextIsDefault: revision.deliveryDateTextIsDefault,
      containers,
      fallbackContainerNos,
    };
  }

  return (
    <main className="office-main-content flex flex-1 flex-col gap-4 py-6" data-pod-edit-page="true">
      <PodSubnav
        active="documents"
        locale={locale}
        showDocuments={abilities.read}
        showWarehouses={canReadPodWarehouses(currentUser)}
      />
      <BackLink
        href={withReturnTo(
          `/pod/${encodeURIComponent(id)}`,
          resolveReturnTo(returnTo, "/pod"),
        )}
        label={t("i18n.pod.backToDetail")}
      />
      {seed ? (
        <>
          <section className="border border-zinc-200 bg-white p-5 shadow-sm">
            <p className="text-sm font-semibold uppercase text-teal-700">{t("POD")}</p>
            <h1 className="mt-2 break-all text-2xl font-semibold text-zinc-950">
              {format("i18n.pod.composer.editTitle", { pod: seed.podNumber })}
            </h1>
            <p className="mt-3 max-w-3xl text-sm leading-6 text-zinc-600">
              {format("i18n.pod.composer.editDescription", { revision: seed.revisionNo })}
            </p>
          </section>
          <PodComposer
            fulfillmentCenters={fcs
              .filter((item) => item.active)
              .map((item) => ({ id: item.id, code: item.code, printAddress: item.printAddress }))}
            seed={seed}
          />
        </>
      ) : (
        <PodLoadFailed code={errorCode} locale={locale} messageKey={podErrorKey(errorCode)} />
      )}
    </main>
  );
}
