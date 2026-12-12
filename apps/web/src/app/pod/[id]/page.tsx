import { BackLink } from "@/components/layout/back-link";
import { PodDetailPanel } from "@/components/pod/pod-detail-panel";
import { podErrorKey } from "@/components/pod/pod-flow";
import { PodForbidden, PodLoadFailed, PodSubnav } from "@/components/pod/pod-page-chrome";
import { ApiClientError, getPodDocument, type PodDocumentDetail } from "@/lib/api-client";
import { getServerLocale } from "@/lib/i18n/server";
import { createTranslator } from "@/lib/i18n/translator";
import { canReadPodWarehouses, podDocumentAbilities } from "@/lib/permissions";
import { resolveReturnTo } from "@/lib/return-to";
import { getServerApiOptions, getServerCurrentUser } from "@/lib/server-auth";

export const dynamic = "force-dynamic";

export default async function PodDetailPage({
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
  const { t } = createTranslator(locale);
  const backHref = resolveReturnTo(returnTo, "/pod");
  const abilities = podDocumentAbilities(currentUser);
  if (!abilities.read) return <PodForbidden locale={locale} />;

  let detail: PodDocumentDetail | null = null;
  let errorCode = "";
  try {
    detail = await getPodDocument(id, await getServerApiOptions());
  } catch (error) {
    errorCode = error instanceof ApiClientError ? error.code : "POD_REQUEST_FAILED";
  }

  return (
    <main className="office-main-content flex flex-1 flex-col gap-4 py-6" data-pod-detail-page="true">
      <PodSubnav
        active="documents"
        locale={locale}
        showDocuments
        showWarehouses={canReadPodWarehouses(currentUser)}
      />
      <BackLink href={backHref} label={t("i18n.pod.backToList")} />
      {detail ? (
        <PodDetailPanel abilities={abilities} initial={detail} listHref={backHref} />
      ) : (
        <PodLoadFailed code={errorCode} locale={locale} messageKey={podErrorKey(errorCode)} />
      )}
    </main>
  );
}
