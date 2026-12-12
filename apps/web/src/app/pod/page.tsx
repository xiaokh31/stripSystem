import Link from "next/link";
import { redirect } from "next/navigation";
import { PodForbidden, PodLoadFailed, PodSubnav } from "@/components/pod/pod-page-chrome";
import { podErrorKey, podGenerationKey, podStatusKey } from "@/components/pod/pod-flow";
import { POD_INPUT, POD_LABEL, POD_PRIMARY, POD_SECONDARY } from "@/components/pod/pod-styles";
import {
  ApiClientError,
  listFulfillmentCenters,
  listPodDocuments,
  type FulfillmentCenterResponse,
  type PodDocumentListFilters,
  type PodDocumentListResponse,
} from "@/lib/api-client";
import { formatLocalizedOperationalDateTime } from "@/lib/date-time";
import { getServerLocale } from "@/lib/i18n/server";
import { createTranslator } from "@/lib/i18n/translator";
import { canReadPodWarehouses, podDocumentAbilities } from "@/lib/permissions";
import { withReturnTo } from "@/lib/return-to";
import { getServerApiOptions, getServerCurrentUser } from "@/lib/server-auth";

export const dynamic = "force-dynamic";

const PAGE_SIZE = 25;
const FILTER_KEYS = [
  "podNumber",
  "fulfillmentCenterId",
  "containerNo",
  "fbaShipmentId",
  "isaId",
  "dateFrom",
  "dateTo",
  "status",
] as const;

type SearchParams = Record<string, string | string[] | undefined>;

function first(value: string | string[] | undefined): string {
  return (Array.isArray(value) ? value[0] : value)?.trim() ?? "";
}

export default async function PodListPage({
  searchParams,
}: {
  searchParams: Promise<SearchParams>;
}) {
  const [locale, currentUser, params] = await Promise.all([
    getServerLocale(),
    getServerCurrentUser(),
    searchParams,
  ]);
  const { format, t } = createTranslator(locale);
  const abilities = podDocumentAbilities(currentUser);
  const canReadWarehouses = canReadPodWarehouses(currentUser);

  if (!abilities.read) {
    if (canReadWarehouses) {
      // The POD menu still leads to the Warehouse List for users without POD documents.
      redirect("/pod/warehouses");
    }
    return <PodForbidden locale={locale} />;
  }

  const values = Object.fromEntries(
    FILTER_KEYS.map((key) => [key, first(params[key])]),
  ) as Record<(typeof FILTER_KEYS)[number], string>;
  const page = Math.max(1, Number.parseInt(first(params.page), 10) || 1);
  const filters: PodDocumentListFilters = {
    ...values,
    status: (["ACTIVE", "VOIDED"].includes(values.status)
      ? values.status
      : "all") as PodDocumentListFilters["status"],
    page,
    pageSize: PAGE_SIZE,
  };

  const options = await getServerApiOptions();
  let result: PodDocumentListResponse | null = null;
  let errorCode: string | null = null;
  let fcs: FulfillmentCenterResponse[] = [];
  const [listResult, fcResult] = await Promise.allSettled([
    listPodDocuments(filters, options),
    canReadWarehouses ? listFulfillmentCenters({ status: "all" }, options) : Promise.resolve(null),
  ]);
  if (listResult.status === "fulfilled") {
    result = listResult.value;
  } else {
    errorCode =
      listResult.reason instanceof ApiClientError ? listResult.reason.code : "POD_REQUEST_FAILED";
  }
  if (fcResult.status === "fulfilled" && fcResult.value) {
    fcs = fcResult.value.items;
  }

  const totalPages = result ? Math.max(1, Math.ceil(result.total / PAGE_SIZE)) : 1;
  const pageHref = (target: number) => {
    const query = new URLSearchParams();
    for (const key of FILTER_KEYS) if (values[key]) query.set(key, values[key]);
    if (target > 1) query.set("page", String(target));
    const text = query.toString();
    return text ? `/pod?${text}` : "/pod";
  };
  const listHref = pageHref(page);

  return (
    <main className="office-main-content flex flex-1 flex-col gap-4 py-6" data-pod-list-page="true">
      <PodSubnav active="documents" locale={locale} showDocuments showWarehouses={canReadWarehouses} />
      <section className="border border-zinc-200 bg-white p-5 shadow-sm">
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div className="min-w-0">
            <p className="text-sm font-semibold uppercase text-teal-700">{t("POD")}</p>
            <h1 className="mt-2 text-2xl font-semibold text-zinc-950">{t("i18n.pod.list.title")}</h1>
            <p className="mt-3 max-w-3xl text-sm leading-6 text-zinc-600">
              {t("i18n.pod.list.description")}
            </p>
          </div>
          {abilities.create ? (
            <Link className={POD_PRIMARY} data-pod-new="true" href={withReturnTo("/pod/new", listHref)}>
              {t("i18n.pod.list.new")}
            </Link>
          ) : null}
        </div>
      </section>

      <section className="border border-zinc-200 bg-white p-5 shadow-sm">
        <form
          action="/pod"
          className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4"
          method="get"
          role="search"
        >
          <label className={POD_LABEL}>
            {t("i18n.pod.podNumber")}
            <input className={POD_INPUT} defaultValue={values.podNumber} name="podNumber" />
          </label>
          <label className={POD_LABEL}>
            {t("i18n.pod.fulfillmentCenter")}
            <select className={POD_INPUT} defaultValue={values.fulfillmentCenterId} name="fulfillmentCenterId">
              <option value="">{t("i18n.pod.list.anyFc")}</option>
              {fcs.map((fc) => (
                <option key={fc.id} value={fc.id}>
                  {fc.code}
                </option>
              ))}
            </select>
          </label>
          <label className={POD_LABEL}>
            {t("Container number")}
            <input className={POD_INPUT} defaultValue={values.containerNo} name="containerNo" />
          </label>
          <label className={POD_LABEL}>
            {t("i18n.pod.fba")}
            <input className={POD_INPUT} defaultValue={values.fbaShipmentId} name="fbaShipmentId" />
          </label>
          <label className={POD_LABEL}>
            {t("i18n.pod.isa")}
            <input className={POD_INPUT} defaultValue={values.isaId} name="isaId" />
          </label>
          <label className={POD_LABEL}>
            {t("i18n.pod.list.dateFrom")}
            <input className={POD_INPUT} defaultValue={values.dateFrom} name="dateFrom" type="date" />
          </label>
          <label className={POD_LABEL}>
            {t("i18n.pod.list.dateTo")}
            <input className={POD_INPUT} defaultValue={values.dateTo} name="dateTo" type="date" />
          </label>
          <label className={POD_LABEL}>
            {t("Status")}
            <select className={POD_INPUT} defaultValue={filters.status} name="status">
              <option value="all">{t("i18n.pod.list.anyStatus")}</option>
              <option value="ACTIVE">{t("i18n.pod.status.active")}</option>
              <option value="VOIDED">{t("i18n.pod.status.voided")}</option>
            </select>
          </label>
          <div className="flex flex-wrap items-end gap-2 sm:col-span-2 lg:col-span-4">
            <button className={POD_PRIMARY} type="submit">
              {t("i18n.pod.list.search")}
            </button>
            <Link className={POD_SECONDARY} href="/pod">
              {t("i18n.pod.list.reset")}
            </Link>
          </div>
        </form>
      </section>

      {result ? (
        <section className="border border-zinc-200 bg-white p-5 shadow-sm">
          <p className="text-sm text-zinc-600" data-pod-list-total={result.total}>
            {format("i18n.pod.list.count", { count: result.total })}
          </p>
          {result.items.length === 0 ? (
            <p className="mt-3 text-sm text-zinc-600" data-pod-list-empty="true">
              {t("i18n.pod.list.empty")}
            </p>
          ) : (
            <div className="mt-3 overflow-x-auto border border-zinc-200">
              <table className="w-full min-w-[920px] text-sm whitespace-nowrap">
                <thead className="bg-zinc-100 text-left text-xs font-semibold text-zinc-700">
                  <tr>
                    <th className="px-3 py-2">{t("i18n.pod.podNumber")}</th>
                    <th className="px-3 py-2">{t("Status")}</th>
                    <th className="px-3 py-2">{t("i18n.pod.fulfillmentCenter")}</th>
                    <th className="px-3 py-2">{t("Container number")}</th>
                    <th className="px-3 py-2">{t("i18n.pod.isa")}</th>
                    <th className="px-3 py-2">{t("i18n.pod.appointment")}</th>
                    <th className="px-3 py-2">{t("i18n.pod.totals")}</th>
                    <th className="px-3 py-2">{t("i18n.pod.list.generation")}</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-zinc-200">
                  {result.items.map((item) => {
                    const voided = item.status === "VOIDED";
                    return (
                      <tr
                        className={voided ? "bg-red-50 text-zinc-600" : undefined}
                        data-pod-row={item.podNumber}
                        data-pod-row-status={item.status}
                        key={item.id}
                      >
                        <td className="px-3 py-2">
                          <Link
                            className={`font-data font-semibold text-teal-700 underline ${voided ? "line-through" : ""}`}
                            data-i18n-ignore="true"
                            href={withReturnTo(`/pod/${item.id}`, listHref)}
                          >
                            {item.podNumber}
                          </Link>
                          <span className="ml-1 text-xs text-zinc-500">
                            {format("i18n.pod.revisionLabel", { revision: item.currentRevisionNo })}
                          </span>
                        </td>
                        <td className="px-3 py-2">
                          <span
                            className={
                              voided
                                ? "border border-red-700 bg-red-50 px-2 py-0.5 text-xs font-bold uppercase text-red-800"
                                : "border border-emerald-300 bg-emerald-50 px-2 py-0.5 text-xs font-semibold uppercase text-emerald-800"
                            }
                          >
                            {t(podStatusKey(item.status))}
                          </span>
                        </td>
                        <td className="font-data px-3 py-2" data-i18n-ignore="true">
                          {item.fulfillmentCenter.code}
                        </td>
                        <td className="font-data px-3 py-2" data-i18n-ignore="true">
                          {item.containerNos.join(", ")}
                        </td>
                        <td className="font-data px-3 py-2" data-i18n-ignore="true">
                          {item.isaId}
                        </td>
                        <td className="font-data px-3 py-2">
                          {item.appointmentAt
                            ? formatLocalizedOperationalDateTime(item.appointmentAt, locale)
                            : ""}
                        </td>
                        <td className="px-3 py-2">
                          {item.totals
                            ? format("i18n.pod.totalsValue", {
                                pallets: item.totals.pallets,
                                cartons: item.totals.cartons,
                              })
                            : ""}
                        </td>
                        <td className="px-3 py-2">
                          <span className="text-xs font-semibold">{t(podGenerationKey(item.generationStatus))}</span>
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          )}
          {totalPages > 1 ? (
            <nav aria-label={t("i18n.pod.list.pagination")} className="mt-3 flex flex-wrap items-center gap-2 text-sm">
              {page > 1 ? (
                <Link className={POD_SECONDARY} href={pageHref(page - 1)}>
                  {t("Previous page")}
                </Link>
              ) : null}
              <span className="text-zinc-600">
                {format("i18n.inventory.pageStatus", { page, totalPages })}
              </span>
              {page < totalPages ? (
                <Link className={POD_SECONDARY} href={pageHref(page + 1)}>
                  {t("Next page")}
                </Link>
              ) : null}
            </nav>
          ) : null}
        </section>
      ) : (
        <PodLoadFailed code={errorCode ?? ""} locale={locale} messageKey={podErrorKey(errorCode)} />
      )}
    </main>
  );
}
