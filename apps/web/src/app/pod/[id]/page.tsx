import { PodDetailPanel } from "@/components/pod/pod-detail-panel";
import { podErrorKey } from "@/components/pod/pod-flow";
import { PodForbidden, PodLoadFailed, PodSubnav } from "@/components/pod/pod-page-chrome";
import { ApiClientError, getPodDocument, type PodDocumentDetail } from "@/lib/api-client";
import { getServerLocale } from "@/lib/i18n/server";
import { canReadPodWarehouses, podDocumentAbilities } from "@/lib/permissions";
import { getServerApiOptions, getServerCurrentUser } from "@/lib/server-auth";

export const dynamic = "force-dynamic";

export default async function PodDetailPage({ params }: { params: Promise<{ id: string }> }) {
  const [locale, currentUser, { id }] = await Promise.all([
    getServerLocale(),
    getServerCurrentUser(),
    params,
  ]);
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
      {detail ? (
        <PodDetailPanel abilities={abilities} initial={detail} />
      ) : (
        <PodLoadFailed code={errorCode} locale={locale} messageKey={podErrorKey(errorCode)} />
      )}
    </main>
  );
}
