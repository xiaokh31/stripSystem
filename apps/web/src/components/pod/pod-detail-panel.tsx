"use client";

import Link from "next/link";
import { useEffect, useRef, useState } from "react";
import { useI18n } from "@/components/i18n/i18n-provider";
import {
  ApiClientError,
  generatePodRevision,
  getPodDocument,
  getPodRevisionDownloadUrl,
  printPodRevision,
  voidPodDocument,
  type PodDocumentDetail,
  type PodRevision,
  type PodRevisionSummary,
} from "@/lib/api-client";
import { formatLocalizedOperationalDateTime } from "@/lib/date-time";
import type { PodDocumentAbilities } from "@/lib/permissions";
import { withReturnTo } from "@/lib/return-to";
import {
  podAuditEventKey,
  podErrorKey,
  podGenerationKey,
  podStatusKey,
} from "./pod-flow";
import {
  POD_DANGER,
  POD_LABEL,
  POD_PRIMARY,
  POD_SECONDARY,
  POD_SECTION,
  POD_SMALL,
} from "./pod-styles";

const POLL_INTERVAL_MS = 2000;
const POLL_LIMIT = 150;

type Notice = {
  tone: "danger" | "success";
  key: "error" | "printDownloaded" | "printed" | "regenerated" | "voided";
  code?: string;
  revisionNo?: number;
};

export function PodDetailPanel({
  abilities,
  initial,
  listHref,
}: {
  abilities: PodDocumentAbilities;
  initial: PodDocumentDetail;
  /** Validated POD list URL, passed on so the edit page can return here. */
  listHref: string;
}) {
  const { format, locale, t } = useI18n();
  const [detail, setDetail] = useState(initial);
  const [notice, setNotice] = useState<Notice | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [voidOpen, setVoidOpen] = useState(false);
  const [voidConfirm, setVoidConfirm] = useState(false);
  const [voidReason, setVoidReason] = useState("");
  const [printUrl, setPrintUrl] = useState<string | null>(null);
  const polls = useRef(0);
  const current = detail.currentRevision;
  const isActive = detail.status === "ACTIVE";
  const queued = current?.generationStatus === "QUEUED";

  useEffect(() => {
    if (!queued) return undefined;
    const timer = window.setTimeout(() => {
      polls.current += 1;
      if (polls.current > POLL_LIMIT) return;
      void getPodDocument(detail.id)
        .then(setDetail)
        .catch(() => undefined);
    }, POLL_INTERVAL_MS);
    return () => window.clearTimeout(timer);
  }, [detail, queued]);

  useEffect(
    () => () => {
      if (printUrl) URL.revokeObjectURL(printUrl);
    },
    [printUrl],
  );

  async function refresh() {
    setDetail(await getPodDocument(detail.id));
  }

  function fail(error: unknown) {
    setNotice({
      tone: "danger",
      key: "error",
      code: error instanceof ApiClientError ? error.code : "POD_REQUEST_FAILED",
    });
  }

  async function print(revisionNo: number) {
    setBusy(`print-${revisionNo}`);
    setNotice(null);
    try {
      const blob = await printPodRevision(detail.id, revisionNo);
      const pdf = blob instanceof Blob ? blob : new Blob([blob], { type: "application/pdf" });
      if (navigator.pdfViewerEnabled === false) {
        // No built-in PDF viewer: hand the same bytes over as a file to print.
        const url = URL.createObjectURL(pdf);
        const link = document.createElement("a");
        link.href = url;
        link.download = `${detail.podNumber}-r${revisionNo}.pdf`;
        link.click();
        window.setTimeout(() => URL.revokeObjectURL(url), 60_000);
        setNotice({ tone: "success", key: "printDownloaded", revisionNo });
      } else {
        setPrintUrl(URL.createObjectURL(pdf));
        setNotice({ tone: "success", key: "printed", revisionNo });
      }
      await refresh();
    } catch (error) {
      fail(error);
    } finally {
      setBusy(null);
    }
  }

  async function regenerate(revisionNo: number) {
    setBusy(`generate-${revisionNo}`);
    setNotice(null);
    try {
      await generatePodRevision(detail.id, revisionNo);
      setNotice({ tone: "success", key: "regenerated", revisionNo });
      polls.current = 0;
      await refresh();
    } catch (error) {
      fail(error);
      await refresh().catch(() => undefined);
    } finally {
      setBusy(null);
    }
  }

  async function confirmVoid() {
    setBusy("void");
    setNotice(null);
    try {
      await voidPodDocument(detail.id, voidReason.trim());
      setVoidOpen(false);
      setVoidConfirm(false);
      setVoidReason("");
      setNotice({ tone: "success", key: "voided" });
      await refresh();
    } catch (error) {
      setVoidConfirm(false);
      fail(error);
    } finally {
      setBusy(null);
    }
  }

  const dateText = (value: string | null) =>
    value ? formatLocalizedOperationalDateTime(value, locale) : "";

  return (
    <div className="flex min-w-0 flex-col gap-4" data-pod-detail={detail.podNumber} data-pod-status={detail.status}>
      <section className={POD_SECTION}>
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div className="min-w-0">
            <p className="text-xs font-semibold uppercase text-teal-700">{t("POD")}</p>
            <h1 className="font-data mt-1 break-all text-2xl font-semibold text-zinc-950" data-i18n-ignore="true">
              {detail.podNumber}
            </h1>
            <p className="mt-1 text-sm text-zinc-600">
              {format("i18n.pod.detail.headline", {
                fc: detail.fulfillmentCenter.code,
                revision: detail.currentRevisionNo,
              })}
            </p>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <StatusChip status={detail.status} />
            {isActive && abilities.update ? (
              <Link
                className={POD_SECONDARY}
                data-pod-edit="true"
                href={withReturnTo(`/pod/${detail.id}/edit`, listHref)}
              >
                {t("i18n.pod.detail.edit")}
              </Link>
            ) : null}
            {isActive && abilities.void ? (
              <button
                className={POD_SMALL}
                data-pod-void-open="true"
                onClick={() => {
                  setVoidOpen(true);
                  setVoidConfirm(false);
                }}
                type="button"
              >
                {t("i18n.pod.detail.void")}
              </button>
            ) : null}
          </div>
        </div>
        {!isActive ? (
          <div
            className="mt-3 border-l-4 border-red-700 bg-red-50 px-3 py-2 text-sm text-red-900"
            data-pod-voided="true"
            role="status"
          >
            <p className="font-semibold">
              {format("i18n.pod.detail.voidedAt", { time: dateText(detail.voidedAt) })}
            </p>
            <p className="mt-1 break-words">
              {t("i18n.pod.detail.voidReason")}{" "}
              <span data-i18n-ignore="true">{detail.voidReason}</span>
            </p>
          </div>
        ) : null}
        {voidOpen && isActive ? (
          <form
            className="mt-3 flex flex-col gap-2 border border-red-200 bg-red-50 p-3"
            data-pod-void-form="true"
            onSubmit={(event) => {
              event.preventDefault();
              if (voidReason.trim()) setVoidConfirm(true);
            }}
          >
            <label className={POD_LABEL}>
              {t("i18n.pod.detail.voidReasonLabel")}
              <textarea
                className="min-h-20 w-full border border-zinc-300 bg-white px-3 py-2 text-sm text-zinc-950 focus:border-teal-700 focus:outline-none"
                maxLength={500}
                name="voidReason"
                onChange={(event) => {
                  setVoidReason(event.target.value);
                  setVoidConfirm(false);
                }}
                required
                value={voidReason}
              />
            </label>
            {voidConfirm ? (
              <div className="flex flex-col gap-2" data-pod-void-confirm="true" role="alertdialog">
                <p className="text-sm font-semibold text-red-900">
                  {format("i18n.pod.detail.voidConfirmText", { pod: detail.podNumber })}
                </p>
                <div className="flex flex-wrap gap-2">
                  <button
                    className={POD_DANGER}
                    disabled={busy === "void"}
                    onClick={() => void confirmVoid()}
                    type="button"
                  >
                    {t("i18n.pod.detail.voidConfirm")}
                  </button>
                  <button className={POD_SECONDARY} onClick={() => setVoidConfirm(false)} type="button">
                    {t("Cancel")}
                  </button>
                </div>
              </div>
            ) : (
              <div className="flex flex-wrap gap-2">
                <button className={POD_DANGER} disabled={!voidReason.trim()} type="submit">
                  {t("i18n.pod.detail.voidContinue")}
                </button>
                <button className={POD_SECONDARY} onClick={() => setVoidOpen(false)} type="button">
                  {t("Cancel")}
                </button>
              </div>
            )}
          </form>
        ) : null}
        {notice ? (
          <p
            className={
              notice.tone === "success"
                ? "mt-3 border-l-4 border-emerald-600 bg-emerald-50 px-3 py-2 text-sm text-emerald-900"
                : "mt-3 border-l-4 border-red-700 bg-red-50 px-3 py-2 text-sm text-red-900"
            }
            data-pod-notice={notice.key}
            data-pod-notice-code={notice.code}
            role={notice.tone === "success" ? "status" : "alert"}
          >
            {notice.key === "error"
              ? t(podErrorKey(notice.code))
              : notice.key === "printed"
                ? format("i18n.pod.detail.printed", { revision: notice.revisionNo ?? 0 })
                : notice.key === "printDownloaded"
                  ? format("i18n.pod.detail.printDownloaded", { revision: notice.revisionNo ?? 0 })
                : notice.key === "regenerated"
                  ? format("i18n.pod.detail.regenerated", { revision: notice.revisionNo ?? 0 })
                  : t("i18n.pod.detail.voided")}
          </p>
        ) : null}
      </section>

      {current ? (
        <CurrentRevision
          abilities={abilities}
          busy={busy}
          detail={detail}
          onPrint={print}
          onRegenerate={regenerate}
          revision={current}
        />
      ) : null}

      <RevisionHistory
        abilities={abilities}
        busy={busy}
        detail={detail}
        onPrint={print}
      />

      <section className={POD_SECTION}>
        <h2 className="text-base font-semibold text-zinc-950">{t("i18n.pod.detail.printEvents")}</h2>
        {detail.printEvents.length === 0 ? (
          <p className="mt-2 text-sm text-zinc-600">{t("i18n.pod.detail.noPrintEvents")}</p>
        ) : (
          <ul className="mt-2 divide-y divide-zinc-200 text-sm" data-pod-print-events={detail.printEvents.length}>
            {detail.printEvents.map((event) => (
              <li className="flex flex-wrap gap-x-3 gap-y-1 py-2" key={event.id}>
                <span className="font-data text-zinc-700">{dateText(event.requestedAt)}</span>
                <span>{format("i18n.pod.revisionLabel", { revision: event.revisionNo })}</span>
                <span className="break-all text-zinc-600" data-i18n-ignore="true">
                  {event.actorDisplaySnapshot}
                </span>
              </li>
            ))}
          </ul>
        )}
      </section>

      <section className={POD_SECTION}>
        <h2 className="text-base font-semibold text-zinc-950">{t("i18n.pod.detail.auditEvents")}</h2>
        <ul className="mt-2 divide-y divide-zinc-200 text-sm" data-pod-audit-events={detail.auditEvents.length}>
          {detail.auditEvents.map((event) => (
            <li className="flex flex-wrap gap-x-3 gap-y-1 py-2" data-pod-audit-event={event.eventCode} key={event.id}>
              <span className="font-data text-zinc-700">{dateText(event.occurredAt)}</span>
              <span className="font-semibold text-zinc-950">{t(podAuditEventKey(event.eventCode))}</span>
              {event.revisionNo ? (
                <span>{format("i18n.pod.revisionLabel", { revision: event.revisionNo })}</span>
              ) : null}
              <span className="break-all text-zinc-600" data-i18n-ignore="true">
                {event.actorDisplaySnapshot}
              </span>
            </li>
          ))}
        </ul>
      </section>

      {printUrl ? (
        <iframe
          className="pointer-events-none fixed bottom-0 right-0 h-px w-px opacity-0"
          data-pod-print-frame="true"
          onLoad={(event) => {
            try {
              event.currentTarget.contentWindow?.focus();
              event.currentTarget.contentWindow?.print();
            } catch {
              // The PDF stays open in the frame; the print event is already recorded.
            }
          }}
          src={printUrl}
          tabIndex={-1}
          title={t("i18n.pod.detail.printFrame")}
        />
      ) : null}
    </div>
  );
}

function StatusChip({ status }: { status: string }) {
  const { t } = useI18n();
  return (
    <span
      className={
        status === "VOIDED"
          ? "border border-red-700 bg-red-50 px-2 py-1 text-xs font-bold uppercase text-red-800"
          : "border border-emerald-300 bg-emerald-50 px-2 py-1 text-xs font-semibold uppercase text-emerald-800"
      }
      data-pod-status-chip={status}
    >
      {t(podStatusKey(status))}
    </span>
  );
}

export function GenerationChip({ status }: { status: string | null }) {
  const { t } = useI18n();
  const tone =
    status === "GENERATED"
      ? "border-emerald-300 bg-emerald-50 text-emerald-800"
      : status === "FAILED"
        ? "border-red-300 bg-red-50 text-red-800"
        : "border-amber-300 bg-amber-50 text-amber-900";
  return (
    <span className={`border px-2 py-0.5 text-xs font-semibold ${tone}`} data-pod-generation={status ?? ""}>
      {t(podGenerationKey(status))}
    </span>
  );
}

function CurrentRevision({
  abilities,
  busy,
  detail,
  onPrint,
  onRegenerate,
  revision,
}: {
  abilities: PodDocumentAbilities;
  busy: string | null;
  detail: PodDocumentDetail;
  onPrint: (revisionNo: number) => Promise<void>;
  onRegenerate: (revisionNo: number) => Promise<void>;
  revision: PodRevision;
}) {
  const { format, locale, t } = useI18n();
  const isActive = detail.status === "ACTIVE";
  const generated = revision.generationStatus === "GENERATED";

  return (
    <section className={POD_SECTION} data-pod-current-revision={revision.revisionNo}>
      <div className="flex flex-wrap items-center justify-between gap-3">
        <h2 className="text-base font-semibold text-zinc-950">
          {format("i18n.pod.detail.currentRevision", { revision: revision.revisionNo })}
        </h2>
        <GenerationChip status={revision.generationStatus} />
      </div>
      {revision.generationStatus === "QUEUED" ? (
        <p className="mt-2 text-sm text-zinc-600" role="status">
          {t("i18n.pod.detail.queuedHint")}
        </p>
      ) : null}
      {revision.generationStatus === "FAILED" ? (
        <div className="mt-2 border-l-4 border-red-700 bg-red-50 px-3 py-2 text-sm text-red-900" role="alert">
          <p>{t(podErrorKey(revision.generationErrorCode))}</p>
          <p className="mt-1 text-xs font-semibold" data-i18n-ignore="true">
            {revision.generationErrorCode}
          </p>
          {isActive && abilities.update ? (
            <button
              className={`${POD_SMALL} mt-2`}
              data-pod-retry="true"
              disabled={busy !== null}
              onClick={() => void onRegenerate(revision.revisionNo)}
              type="button"
            >
              {t("i18n.pod.detail.retry")}
            </button>
          ) : null}
        </div>
      ) : null}

      {generated ? (
        <div className="mt-3 flex flex-col gap-2">
          <div className="flex flex-wrap gap-2">
            {isActive && abilities.print ? (
              <button
                className={POD_PRIMARY}
                data-pod-print={revision.revisionNo}
                disabled={busy !== null}
                onClick={() => void onPrint(revision.revisionNo)}
                type="button"
              >
                {t("i18n.pod.detail.print")}
              </button>
            ) : null}
            <a
              className={POD_SECONDARY}
              data-pod-download-pdf={revision.revisionNo}
              download
              href={getPodRevisionDownloadUrl(detail.id, revision.revisionNo, "pdf")}
            >
              {t("i18n.pod.detail.downloadPdf")}
            </a>
            <a
              className={POD_SECONDARY}
              data-pod-download-xlsx={revision.revisionNo}
              download
              href={getPodRevisionDownloadUrl(detail.id, revision.revisionNo, "xlsx")}
            >
              {t("i18n.pod.detail.downloadXlsx")}
            </a>
          </div>
          <p className="text-xs text-zinc-600" data-pod-xlsx-note="true">
            {t("i18n.pod.detail.xlsxNote")}
          </p>
        </div>
      ) : null}

      <dl className="mt-4 grid gap-3 text-sm sm:grid-cols-2 lg:grid-cols-3">
        <Field label={t("i18n.pod.isa")} value={revision.isaId} />
        <Field
          label={t("i18n.pod.appointment")}
          value={formatLocalizedOperationalDateTime(revision.appointmentAt, locale)}
        />
        <Field
          hint={revision.deliveryDateTextIsDefault ? t("i18n.pod.detail.defaultText") : t("i18n.pod.detail.customText")}
          label={t("i18n.pod.deliveryText")}
          value={revision.deliveryDateText}
        />
        <Field label={t("i18n.pod.totalPallets")} value={String(revision.totals.pallets)} />
        <Field label={t("i18n.pod.totalCartons")} value={String(revision.totals.cartons)} />
        <Field
          label={t("i18n.pod.fulfillmentCenter")}
          value={`${revision.fulfillmentCenterSnapshot.code} · ${revision.fulfillmentCenterSnapshot.address}`}
        />
      </dl>

      {revision.containers.map((container) => (
        <div className="mt-4" data-pod-detail-container={container.containerNo} key={container.containerId}>
          <div className="flex flex-wrap items-center gap-2">
            <h3 className="font-data break-all text-sm font-semibold text-zinc-950" data-i18n-ignore="true">
              {container.containerNo}
            </h3>
            <span className="text-xs text-zinc-600">
              {format("i18n.pod.detail.containerPallets", { pallets: container.palletCount })}
            </span>
            {container.palletOverride !== null ? (
              <span className="border border-amber-400 bg-amber-100 px-1.5 py-0.5 text-[11px] font-semibold text-amber-950">
                {format("i18n.pod.composer.palletAdjusted", {
                  value: container.palletOverride,
                  defaultValue: container.defaultPallets,
                })}
              </span>
            ) : null}
          </div>
          <div className="mt-2 overflow-x-auto border border-zinc-200">
            <table className="w-full min-w-[560px] text-sm whitespace-nowrap">
              <thead className="bg-zinc-100 text-left text-xs font-semibold text-zinc-700">
                <tr>
                  <th className="px-2 py-2">{t("i18n.pod.composer.lineNo")}</th>
                  <th className="px-2 py-2">{t("i18n.pod.fba")}</th>
                  <th className="px-2 py-2">{t("i18n.pod.reference")}</th>
                  <th className="px-2 py-2">{t("Cartons")}</th>
                  <th className="px-2 py-2">{t("i18n.pod.weightKg")}</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-zinc-200">
                {container.lines.map((line) => (
                  <tr key={line.containerLineId}>
                    <td className="font-data px-2 py-1.5">{line.lineNo}</td>
                    <OverriddenCell overridden={line.override.fbaShipmentId !== null} value={line.fbaShipmentId} />
                    <OverriddenCell overridden={line.override.referenceNo !== null} value={line.referenceNo ?? ""} />
                    <OverriddenCell overridden={line.override.cartons !== null} value={String(line.cartons)} />
                    <OverriddenCell overridden={line.override.weightKg !== null} value={line.weightKg ?? ""} />
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      ))}
    </section>
  );
}

function OverriddenCell({ overridden, value }: { overridden: boolean; value: string }) {
  const { t } = useI18n();
  return (
    <td className={`font-data px-2 py-1.5 ${overridden ? "bg-amber-50 text-amber-950" : ""}`}>
      <span className="break-all" data-i18n-ignore="true">{value}</span>
      {overridden ? (
        <span className="ml-1 text-[11px] font-semibold">{t("i18n.pod.detail.overridden")}</span>
      ) : null}
    </td>
  );
}

function Field({ hint, label, value }: { hint?: string; label: string; value: string }) {
  return (
    <div className="min-w-0">
      <dt className="text-xs font-semibold text-zinc-600">{label}</dt>
      <dd className="font-data mt-0.5 break-words text-zinc-950" data-i18n-ignore="true">
        {value}
      </dd>
      {hint ? <dd className="text-[11px] text-zinc-500">{hint}</dd> : null}
    </div>
  );
}

function RevisionHistory({
  abilities,
  busy,
  detail,
  onPrint,
}: {
  abilities: PodDocumentAbilities;
  busy: string | null;
  detail: PodDocumentDetail;
  onPrint: (revisionNo: number) => Promise<void>;
}) {
  const { format, locale, t } = useI18n();
  const isActive = detail.status === "ACTIVE";
  const revisions = [...detail.revisions].sort((left, right) => right.revisionNo - left.revisionNo);
  return (
    <section className={POD_SECTION}>
      <h2 className="text-base font-semibold text-zinc-950">{t("i18n.pod.detail.revisions")}</h2>
      <div className="mt-2 overflow-x-auto border border-zinc-200">
        <table className="w-full min-w-[640px] text-sm whitespace-nowrap" data-pod-revisions={revisions.length}>
          <thead className="bg-zinc-100 text-left text-xs font-semibold text-zinc-700">
            <tr>
              <th className="px-2 py-2">{t("i18n.pod.detail.revision")}</th>
              <th className="px-2 py-2">{t("i18n.pod.detail.savedAt")}</th>
              <th className="px-2 py-2">{t("Status")}</th>
              <th className="px-2 py-2">{t("i18n.pod.totals")}</th>
              <th className="px-2 py-2">{t("Actions")}</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-zinc-200">
            {revisions.map((revision: PodRevisionSummary) => {
              const generated = revision.generationStatus === "GENERATED";
              return (
                <tr data-pod-revision-row={revision.revisionNo} key={revision.id}>
                  <td className="px-2 py-2 font-semibold">
                    {format("i18n.pod.revisionLabel", { revision: revision.revisionNo })}
                  </td>
                  <td className="font-data px-2 py-2 text-zinc-700">
                    {formatLocalizedOperationalDateTime(revision.createdAt, locale)}
                  </td>
                  <td className="px-2 py-2">
                    <GenerationChip status={revision.generationStatus} />
                  </td>
                  <td className="px-2 py-2">
                    {format("i18n.pod.totalsValue", {
                      pallets: revision.totals.pallets,
                      cartons: revision.totals.cartons,
                    })}
                  </td>
                  <td className="px-2 py-2">
                    {generated ? (
                      <div className="flex flex-wrap gap-1">
                        <a
                          className={POD_SMALL}
                          download
                          href={getPodRevisionDownloadUrl(detail.id, revision.revisionNo, "pdf")}
                        >
                          {t("i18n.pod.detail.pdf")}
                        </a>
                        <a
                          className={POD_SMALL}
                          download
                          href={getPodRevisionDownloadUrl(detail.id, revision.revisionNo, "xlsx")}
                        >
                          {t("i18n.pod.detail.xlsx")}
                        </a>
                        {isActive && abilities.print ? (
                          <button
                            className={POD_SMALL}
                            data-pod-reprint={revision.revisionNo}
                            disabled={busy !== null}
                            onClick={() => void onPrint(revision.revisionNo)}
                            type="button"
                          >
                            {t("i18n.pod.detail.reprint")}
                          </button>
                        ) : null}
                      </div>
                    ) : null}
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
    </section>
  );
}
