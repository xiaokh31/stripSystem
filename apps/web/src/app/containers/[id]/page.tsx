import Link from "next/link";
import { BackLink } from "@/components/layout/back-link";
import { ConsolidatedBadge } from "@/components/containers/consolidated-badge";
import { ContainerDestinationCorrections } from "@/components/containers/container-destination-corrections";
import { ContainerGeneratedFiles } from "@/components/containers/container-generated-files";
import { ContainerInventoryAdjustmentPanel } from "@/components/containers/container-inventory-adjustment-panel";
import { ContainerStatusControl } from "@/components/containers/container-status-control";
import { ContainerUnloadingWagePanel } from "@/components/containers/container-unloading-wage-panel";
import {
  formatIssueSummary,
  formatNullable,
  issueList,
  summarizeIssues,
} from "@/components/containers/container-detail-flow";
import { containerStatusLabel } from "@/components/containers/container-files-flow";
import {
  ApiClientError,
  getContainerDetail,
  getContainerGeneratedFiles,
  getContainerInventoryDetailSummary,
  listInventoryAdjustments,
  type ContainerDetailInventorySummaryResponse,
  listUnloadingWageWorkers,
  type ContainerDetailResponse,
  type GeneratedFileResponse,
  type InventoryAdjustmentResponse,
  type UnloadingWageWorkerResponse,
} from "@/lib/api-client";
import type { Locale, MessageKey } from "@/lib/i18n/catalog";
import { getServerLocale } from "@/lib/i18n/server";
import { createTranslator } from "@/lib/i18n/translator";
import { resolveReturnTo, withReturnTo } from "@/lib/return-to";
import {
  canAdjustInventory,
  canManageContainerUnloadingWage,
  canReprintLabels,
  hasPermission,
  INVENTORY_READ_PERMISSION,
} from "@/lib/permissions";
import { getServerApiOptions, getServerCurrentUser } from "@/lib/server-auth";
import { firstValue } from "@/components/dashboard/drilldown-flow";

export const dynamic = "force-dynamic";

type ContainerDetailState =
  | {
      container: ContainerDetailResponse;
      files: GeneratedFileResponse[];
      filesError: ApiClientError | null;
      resolvedSelectedFileId?: string;
      selectedFileWasReplaced: boolean;
      ok: true;
    }
  | {
      error: ApiClientError;
      ok: false;
    };

interface ContainerInventoryAdjustmentState {
  historyByDestinationId: Record<string, InventoryAdjustmentResponse[]>;
  historyErrorByDestinationId: Record<string, boolean>;
  inventoryError: boolean;
  inventorySummary: ContainerDetailInventorySummaryResponse | null;
}

export default async function ContainerDetailPage({
  params,
  searchParams,
}: {
  params: Promise<{ id: string }>;
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const { id } = await params;
  const requestedSearchParams = await searchParams;
  const selectedFileId = firstValue(requestedSearchParams.fileId)?.trim();
  const backHref = resolveReturnTo(requestedSearchParams.returnTo, "/containers");
  const locale = await getServerLocale();
  const { t } = createTranslator(locale);
  const state = await loadContainerDetail(id, selectedFileId);

  if (!state.ok) {
    return (
      <ContainerDetailError
        backHref={backHref}
        error={state.error}
        id={id}
        locale={locale}
      />
    );
  }

  const currentUser = await getServerCurrentUser();
  const canReadInventory = hasPermission(
    currentUser,
    INVENTORY_READ_PERMISSION,
  );
  const inventoryAdjustmentState = canReadInventory
    ? await loadContainerInventoryAdjustmentState(
        state.container.id,
        state.container.destinations.map((destination) => destination.id),
      )
    : null;
  const canEditUnloadingWage = canManageContainerUnloadingWage(currentUser);
  const workerDirectory = canEditUnloadingWage
    ? await loadUnloadingWageWorkers()
    : { error: null, items: [] };
  const containerIssues = [
    ...summarizeIssues(state.container.warnings, locale),
    ...summarizeIssues(state.container.errors, locale),
  ];

  return (
    <main
      className="office-main-content flex flex-1 flex-col gap-4 py-6"
      data-record-id={state.container.id}
    >
      <BackLink href={backHref} label={t("i18n.containers.backToList")} />
      <section className="border border-zinc-200 bg-white p-5 shadow-sm">
        <div className="flex flex-wrap items-start justify-between gap-4">
          <div>
            <p className="text-sm font-semibold uppercase text-teal-700">
              {t("Container detail")}
            </p>
            <h1 className="mt-2 flex flex-wrap items-center gap-3 break-all text-2xl font-semibold text-zinc-950">
              {state.container.containerNo}
              <ConsolidatedBadge
                isConsolidated={state.container.isConsolidated}
                locale={locale}
                source={state.container.consolidatedSource}
              />
            </h1>
          </div>
          <div className="flex flex-wrap gap-2">
            {state.container.importFileId ? (
              <Link
                className="inline-flex min-h-10 items-center border border-zinc-300 bg-white px-4 text-sm font-semibold text-zinc-950 hover:bg-zinc-50"
                href={`/imports/${state.container.importFileId}`}
              >
                {t("Import detail")}
              </Link>
            ) : null}
          </div>
        </div>
      </section>

      <section className="grid gap-4 lg:grid-cols-[minmax(0,1fr)_360px]">
        <div className="border border-zinc-200 bg-white p-5 shadow-sm">
          <h2 className="text-base font-semibold text-zinc-950">
            {t("Container status")}
          </h2>
          <dl className="mt-4 grid gap-3 text-sm">
            <DetailRow
              label={t("Container No.")}
              value={state.container.containerNo}
            />
            <DetailRow
              label={t("Company")}
              value={formatNullable(state.container.company)}
            />
            <DetailRow
              label={t("Status")}
              value={
                <StatusBadge locale={locale} status={state.container.status} />
              }
            />
            <DetailRow
              label={t("Total cartons")}
              value={state.container.totalCartons}
            />
            <DetailRow
              label={t("Total volume")}
              value={`${state.container.totalVolumeCbm} CBM`}
            />
            <DetailRow label={t("Format")} value={state.container.sourceFormat} />
            <DetailRow
              label={t("Parser")}
              value={formatNullable(state.container.parserVersion)}
            />
          </dl>
        </div>

        <section className="border border-zinc-200 bg-white p-5 shadow-sm">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <h2 className="text-base font-semibold text-zinc-950">
              {t("Destination summary")}
            </h2>
            <Link
              className="inline-flex min-h-9 items-center border border-zinc-300 bg-white px-3 text-sm font-semibold text-zinc-950 hover:bg-zinc-50"
              href={withReturnTo(
                `/containers/${state.container.id}/corrections`,
                backHref,
              )}
            >
              {t("View modification history")}
            </Link>
          </div>
          <dl className="mt-4 grid gap-3 text-sm">
            <DetailRow
              label={t("Destinations")}
              value={state.container.destinations.length}
            />
            <DetailRow
              label={t("Final pallets")}
              value={state.container.destinations.reduce(
                (total, destination) => total + destination.finalPallets,
                0,
              )}
            />
            <DetailRow
              label={t("Manual overrides")}
              value={
                state.container.destinations.filter(
                  (destination) => destination.manualPallets !== null,
                ).length
              }
            />
            <DetailRow
              label={t("Warnings")}
              value={state.container.destinations.reduce(
                (total, destination) =>
                  total +
                  issueList(destination.warnings, locale).length +
                  issueList(destination.errors, locale).length,
                0,
              )}
            />
          </dl>
        </section>
      </section>

      {containerIssues.length > 0 ? (
        <section className="border border-amber-200 bg-amber-50 p-5 text-amber-950 shadow-sm">
          <h2 className="text-base font-semibold">{t("Container warnings")}</h2>
          <ul className="mt-3 space-y-2 text-sm">
            {containerIssues.map((issue, index) => (
              <li key={`${issue.message}-${issue.count}-${index}`}>
                {formatIssueSummary(issue, locale)}
              </li>
            ))}
          </ul>
        </section>
      ) : null}

      <ContainerStatusControl
        containerId={state.container.id}
        currentStatus={state.container.status}
      />

      <ContainerDestinationCorrections
        containerId={state.container.id}
        containerStatus={state.container.status}
        destinations={state.container.destinations}
        key={destinationIdsVersion(state.container.destinations)}
      />

      <ContainerUnloadingWagePanel
        canEdit={canEditUnloadingWage}
        container={state.container}
        key={unloadingWageVersion(state.container)}
        workerOptions={workerDirectory.items}
        workerOptionsError={workerDirectory.error}
      />

      {inventoryAdjustmentState ? (
        <ContainerInventoryAdjustmentPanel
          canAdjust={canAdjustInventory(currentUser)}
          currentUser={currentUser}
          historyByDestinationId={
            inventoryAdjustmentState.historyByDestinationId
          }
          historyErrorByDestinationId={
            inventoryAdjustmentState.historyErrorByDestinationId
          }
          inventoryError={inventoryAdjustmentState.inventoryError}
          inventorySummary={inventoryAdjustmentState.inventorySummary}
        />
      ) : null}

      {state.filesError ? (
        <ApiErrorPanel
          error={state.filesError}
          locale={locale}
          title={t("Generated files could not be loaded")}
        />
      ) : (
        <div id="generated-files">
          <ContainerGeneratedFiles
            canReprintLabels={canReprintLabels(currentUser)}
            containerId={state.container.id}
            containerStatus={state.container.status}
            initialFiles={state.files}
            selectedFileId={state.resolvedSelectedFileId ?? selectedFileId}
            selectedFileWasReplaced={state.selectedFileWasReplaced}
          />
        </div>
      )}
    </main>
  );
}

async function loadContainerDetail(
  id: string,
  selectedFileId?: string,
): Promise<ContainerDetailState> {
  try {
    const apiOptions = await getServerApiOptions();
    const container = await getContainerDetail(id, apiOptions);
    let files: GeneratedFileResponse[] = [];
    let filesError: ApiClientError | null = null;
    let resolvedSelectedFileId: string | undefined;
    let selectedFileWasReplaced = false;

    try {
      const response = await getContainerGeneratedFiles(
        id,
        selectedFileId,
        apiOptions,
      );
      files = response.items;
      resolvedSelectedFileId = response.selection?.resolvedFileId;
      selectedFileWasReplaced =
        response.selection?.status === "SUPERSEDED_REPLACED";
    } catch (error) {
      filesError = toApiClientError(error);
    }

    return {
      container,
      files,
      filesError,
      ok: true,
      resolvedSelectedFileId,
      selectedFileWasReplaced,
    };
  } catch (error) {
    return { error: toApiClientError(error), ok: false };
  }
}

async function loadUnloadingWageWorkers(): Promise<{
  error: ApiClientError | null;
  items: UnloadingWageWorkerResponse[];
}> {
  try {
    const apiOptions = await getServerApiOptions();
    const response = await listUnloadingWageWorkers(apiOptions);
    return { error: null, items: response.items };
  } catch (error) {
    return { error: toApiClientError(error), items: [] };
  }
}

async function loadContainerInventoryAdjustmentState(
  containerId: string,
  destinationIds: string[],
): Promise<ContainerInventoryAdjustmentState> {
  const apiOptions = await getServerApiOptions();
  const [summaryResult, ...historyResults] = await Promise.allSettled([
    getContainerInventoryDetailSummary(containerId, {}, apiOptions),
    ...destinationIds.map((destinationId) =>
      listInventoryAdjustments(destinationId, apiOptions),
    ),
  ]);
  const historyByDestinationId: Record<string, InventoryAdjustmentResponse[]> = {};
  const historyErrorByDestinationId: Record<string, boolean> = {};

  destinationIds.forEach((destinationId, index) => {
    const result = historyResults[index];
    if (!result || result.status === "rejected") {
      historyErrorByDestinationId[destinationId] = true;
      return;
    }

    historyByDestinationId[destinationId] = result.value.items;
  });

  return {
    historyByDestinationId,
    historyErrorByDestinationId,
    inventoryError: summaryResult.status === "rejected",
    inventorySummary:
      summaryResult.status === "fulfilled" ? summaryResult.value : null,
  };
}

function DetailRow({
  label,
  value,
}: {
  label: string;
  value: React.ReactNode;
}) {
  return (
    <div className="grid gap-1 border-t border-zinc-100 pt-3 sm:grid-cols-[140px_minmax(0,1fr)]">
      <dt className="text-zinc-500">{label}</dt>
      <dd className="break-words font-medium">{value}</dd>
    </div>
  );
}

function StatusBadge({
  locale,
  status,
}: {
  locale: Locale;
  status: string;
}) {
  const styles = statusBadgeStyles(status);

  return (
    <span
      className={`inline-flex min-h-7 items-center rounded px-2.5 text-xs font-semibold ${styles}`}
      title={containerStatusLabel(status, locale)}
    >
      {containerStatusLabel(status, locale)}
    </span>
  );
}

function statusBadgeStyles(status: string): string {
  if (status === "PARSED" || status === "LABELS_GENERATED") {
    return "border-emerald-200 bg-emerald-50 text-emerald-800";
  }
  if (status === "UNLOADED") {
    return "border-teal-200 bg-teal-50 text-teal-800";
  }
  if (status === "LOADING_IN_PROGRESS") {
    return "border-sky-200 bg-sky-50 text-sky-800";
  }
  if (status === "LOADED") {
    return "border-zinc-300 bg-zinc-100 text-zinc-800";
  }
  if (status === "CORRECTED" || status === "REPORT_GENERATED") {
    return "border-amber-200 bg-amber-50 text-amber-800";
  }
  if (status === "ERROR") {
    return "border-red-200 bg-red-50 text-red-800";
  }
  return "border-zinc-200 bg-zinc-50 text-zinc-700";
}

function destinationIdsVersion(
  destinations: ContainerDetailResponse["destinations"],
): string {
  return destinations.map((destination) => destination.id).join("|");
}

function unloadingWageVersion(container: ContainerDetailResponse): string {
  const wage = container.unloadingWage;
  if (!wage) {
    return `${container.id}:empty:${container.payClassification ?? ""}:${
      container.payTrailerNumber ?? ""
    }`;
  }

  return [
    container.id,
    wage.payContainerId,
    wage.classification,
    wage.trailerNumber ?? "",
    wage.status,
    wage.completedAt ?? "",
    wage.associatedContainers.map((item) => item.containerNo).join(","),
    wage.unloaders
      .map(
        (item) =>
          `${item.unloadingWorkerId ?? ""}:${item.workerUserId ?? ""}:${
            item.workerCode
          }:${item.workerName}:${item.note ?? ""}`,
      )
      .join(","),
  ].join("|");
}

function ContainerDetailError({
  backHref,
  error,
  id,
  locale,
}: {
  backHref: string;
  error: ApiClientError;
  id: string;
  locale: Locale;
}) {
  const { format, t } = createTranslator(locale);

  return (
    <main className="office-main-content flex flex-1 flex-col gap-4 py-6">
      <BackLink href={backHref} label={t("i18n.containers.backToList")} />
      <section
        className="border border-red-200 bg-red-50 p-5 text-red-950 shadow-sm"
        role="alert"
      >
        <p className="text-sm font-semibold uppercase">
          {t("Container load failed")}
        </p>
        <h1 className="mt-2 text-xl font-semibold">
          {format("i18n.containers.detailLoadError", { id })}
        </h1>
        <p className="mt-3 text-sm" data-i18n-ignore>
          {error.code}
          {error.status ? ` (${error.status})` : ""}
        </p>
        <p className="mt-2 text-sm">{containerDetailErrorMessage(error, locale)}</p>
      </section>
    </main>
  );
}

function ApiErrorPanel({
  error,
  locale,
  title,
}: {
  error: ApiClientError;
  locale: Locale;
  title: string;
}) {
  return (
    <section
      className="border border-red-200 bg-red-50 p-5 text-red-950 shadow-sm"
      role="alert"
    >
      <h2 className="text-base font-semibold">{title}</h2>
      <p className="mt-2 text-sm" data-i18n-ignore>
        {error.code}
        {error.status ? ` (${error.status})` : ""}
      </p>
      <p className="mt-2 text-sm">{containerDetailErrorMessage(error, locale)}</p>
    </section>
  );
}

const containerDetailErrorKeys: Record<string, MessageKey> = {
  API_NETWORK_ERROR: "The container detail could not be loaded.",
  CONTAINER_DETAIL_LOAD_FAILED: "The container detail could not be loaded.",
};

function containerDetailErrorMessage(
  error: ApiClientError,
  locale: Locale,
): string {
  const { t } = createTranslator(locale);
  const knownKey = containerDetailErrorKeys[error.code];
  return t(knownKey ?? "The container detail could not be loaded.");
}

function toApiClientError(error: unknown): ApiClientError {
  if (error instanceof ApiClientError) {
    return error;
  }

  return new ApiClientError({
    code: "CONTAINER_DETAIL_LOAD_FAILED",
    message:
      error instanceof Error
        ? error.message
        : "The container detail could not be loaded.",
    status: 0,
  });
}
