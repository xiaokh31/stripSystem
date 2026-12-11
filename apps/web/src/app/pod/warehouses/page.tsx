import { PodSubnav } from "@/components/pod/pod-page-chrome";
import { WarehouseListPanel } from "@/components/pod/warehouse-list-panel";
import {
  ApiClientError,
  listFulfillmentCenters,
  type FulfillmentCenterListResponse,
} from "@/lib/api-client";
import { getServerLocale } from "@/lib/i18n/server";
import { createTranslator } from "@/lib/i18n/translator";
import {
  canManagePodWarehouses,
  canReadPodWarehouses,
  podDocumentAbilities,
} from "@/lib/permissions";
import { getServerApiOptions, getServerCurrentUser } from "@/lib/server-auth";
import { warehouseListErrorKey } from "@/components/pod/warehouse-list-flow";

export const dynamic = "force-dynamic";

export default async function PodWarehouseListPage() {
  const [locale, currentUser] = await Promise.all([
    getServerLocale(),
    getServerCurrentUser(),
  ]);
  const { t } = createTranslator(locale);
  const canRead = canReadPodWarehouses(currentUser);

  let initial: FulfillmentCenterListResponse | null = null;
  let loadErrorCode: string | null = null;
  if (canRead) {
    try {
      initial = await listFulfillmentCenters({}, await getServerApiOptions());
    } catch (error) {
      loadErrorCode =
        error instanceof ApiClientError ? error.code : "FC_LOAD_FAILED";
    }
  }

  return (
    <main
      className="office-main-content flex flex-1 flex-col gap-4 py-6"
      data-pod-warehouse-list="true"
    >
      <PodSubnav
        active="warehouses"
        locale={locale}
        showDocuments={podDocumentAbilities(currentUser).read}
        showWarehouses={canRead}
      />
      <section className="border border-zinc-200 bg-white p-5 shadow-sm">
        <p className="text-sm font-semibold uppercase text-teal-700">
          {t("POD")}
        </p>
        <h1 className="mt-2 text-2xl font-semibold text-zinc-950">
          {t("i18n.pod.warehouseList.title")}
        </h1>
        <p className="mt-3 max-w-3xl text-sm leading-6 text-zinc-600">
          {t("i18n.pod.warehouseList.description")}
        </p>
      </section>

      {!canRead ? (
        <p
          className="border-l-4 border-amber-500 bg-amber-50 px-4 py-3 text-sm text-amber-950"
          role="alert"
        >
          {t("Permission denied")}
        </p>
      ) : initial ? (
        <WarehouseListPanel
          canManage={canManagePodWarehouses(currentUser)}
          initial={initial}
        />
      ) : (
        <section
          className="border border-red-200 bg-red-50 p-5 text-red-950 shadow-sm"
          role="alert"
        >
          <h2 className="text-base font-semibold">
            {t("i18n.pod.warehouseList.loadFailed")}
          </h2>
          <p className="mt-2 text-sm">{t(warehouseListErrorKey(loadErrorCode))}</p>
          <p className="mt-2 text-xs font-semibold uppercase" data-i18n-ignore="true">
            {loadErrorCode}
          </p>
        </section>
      )}
    </main>
  );
}
