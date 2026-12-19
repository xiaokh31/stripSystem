"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useMemo, useRef, useState, type FormEvent } from "react";
import { useI18n } from "@/components/i18n/i18n-provider";
import { mergedCellIssueText } from "@/lib/i18n/merged-cell-labels";
import {
  ApiClientError,
  createPodDocument,
  getPodCandidates,
  revisePodDocument,
  type PodLineWarning,
} from "@/lib/api-client";
import {
  operationalDateTimeLocalValue,
  operationalUsDateTimeText,
  parseOperationalDateTimeInput,
} from "@/lib/date-time";
import {
  composerContainerFromCandidates,
  composerLineWarnings,
  composerSelections,
  composerTotals,
  containerIdForErrorPath,
  idempotencyKeyFor,
  lineFbaEditable,
  lineFieldChanged,
  lineIdForErrorPath,
  newIdempotencyKey,
  palletAdjusted,
  palletInputValid,
  podErrorKey,
  podFieldErrors,
  podWarningKey,
  type ComposerContainer,
  type ComposerField,
  type ComposerLine,
  type IdempotencyState,
} from "./pod-flow";
import {
  POD_CELL_INPUT,
  POD_INPUT,
  POD_LABEL,
  POD_PRIMARY,
  POD_SECONDARY,
  POD_SECTION,
  POD_SMALL,
} from "./pod-styles";

export interface PodComposerFc {
  id: string;
  code: string;
  printAddress: string;
}

export interface PodComposerEditSeed {
  podId: string;
  podNumber: string;
  revisionNo: number;
  fulfillmentCenter: PodComposerFc;
  isaId: string;
  appointmentAt: string;
  deliveryDateText: string;
  deliveryDateTextIsDefault: boolean;
  containers: ComposerContainer[];
  /** Containers whose current candidates could not be loaded (saved lines only). */
  fallbackContainerNos: string[];
}

interface Notice {
  code: string;
  extra?: string[];
}

export function PodComposer({
  fulfillmentCenters,
  seed,
}: {
  fulfillmentCenters: PodComposerFc[];
  seed: PodComposerEditSeed | null;
}) {
  const { format, t } = useI18n();
  const router = useRouter();
  const isEdit = seed !== null;
  const [fcQuery, setFcQuery] = useState("");
  const [fcId, setFcId] = useState(seed?.fulfillmentCenter.id ?? "");
  const [containers, setContainers] = useState<ComposerContainer[]>(
    seed?.containers ?? [],
  );
  const [containerNo, setContainerNo] = useState("");
  const [addError, setAddError] = useState<string | null>(null);
  const [adding, setAdding] = useState(false);
  const [isaId, setIsaId] = useState(seed?.isaId ?? "");
  const [appointment, setAppointment] = useState(
    seed ? operationalDateTimeLocalValue(seed.appointmentAt) : "",
  );
  const [deliveryCustom, setDeliveryCustom] = useState(
    seed ? !seed.deliveryDateTextIsDefault : false,
  );
  const [deliveryText, setDeliveryText] = useState(seed?.deliveryDateText ?? "");
  const [notice, setNotice] = useState<Notice | null>(null);
  const [lineErrors, setLineErrors] = useState<Record<string, string[]>>({});
  const [containerErrors, setContainerErrors] = useState<Record<string, string[]>>({});
  const [saving, setSaving] = useState(false);
  const idempotency = useRef<IdempotencyState | null>(null);

  const allFcs = useMemo(() => {
    if (!seed) return fulfillmentCenters;
    return fulfillmentCenters.some((fc) => fc.id === seed.fulfillmentCenter.id)
      ? fulfillmentCenters
      : [seed.fulfillmentCenter, ...fulfillmentCenters];
  }, [fulfillmentCenters, seed]);
  const selectedFc = allFcs.find((fc) => fc.id === fcId) ?? null;
  const fcLocked = isEdit || containers.length > 0;
  const visibleFcs = allFcs.filter(
    (fc) =>
      fc.id === fcId ||
      !fcQuery.trim() ||
      fc.code.toUpperCase().includes(fcQuery.trim().toUpperCase()),
  );
  const appointmentDate = parseOperationalDateTimeInput(appointment);
  const defaultDeliveryText = appointmentDate
    ? operationalUsDateTimeText(appointmentDate)
    : "";
  const shownDeliveryText = deliveryCustom ? deliveryText : defaultDeliveryText;
  const totals = composerTotals(containers);

  function updateContainer(
    containerId: string,
    update: (container: ComposerContainer) => ComposerContainer,
  ) {
    setContainers((current) =>
      current.map((container) =>
        container.containerId === containerId ? update(container) : container,
      ),
    );
  }

  function updateLine(
    containerId: string,
    lineId: string,
    update: (line: ComposerLine) => ComposerLine,
  ) {
    updateContainer(containerId, (container) => ({
      ...container,
      lines: container.lines.map((line) =>
        line.containerLineId === lineId ? update(line) : line,
      ),
    }));
  }

  async function addContainer(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setAddError(null);
    const value = containerNo.trim().toUpperCase();
    if (!fcId) {
      setAddError("POD_FC_REQUIRED");
      return;
    }
    if (!value) {
      setAddError("POD_CONTAINER_NO_REQUIRED");
      return;
    }
    if (containers.some((container) => container.containerNo.toUpperCase() === value)) {
      setAddError("POD_CONTAINER_ALREADY_ADDED");
      return;
    }
    setAdding(true);
    try {
      const candidates = await getPodCandidates({
        fulfillmentCenterId: fcId,
        containerNo: value,
        excludePodDocumentId: seed?.podId,
      });
      setContainers((current) =>
        current.some((item) => item.containerId === candidates.container.id)
          ? current
          : [...current, composerContainerFromCandidates(candidates)],
      );
      setContainerNo("");
    } catch (error) {
      setAddError(error instanceof ApiClientError ? error.code : "POD_REQUEST_FAILED");
    } finally {
      setAdding(false);
    }
  }

  function removeContainer(containerId: string) {
    setContainers((current) =>
      current.filter((container) => container.containerId !== containerId),
    );
  }

  function localProblems(): string[] {
    const problems: string[] = [];
    if (!fcId) problems.push("POD_FC_REQUIRED");
    if (containers.length === 0) problems.push("POD_CONTAINERS_REQUIRED");
    if (!/^[0-9]{1,20}$/.test(isaId.trim())) problems.push("POD_ISA_INVALID");
    if (!appointmentDate) problems.push("POD_APPOINTMENT_INVALID");
    if (containers.some((container) => !palletInputValid(container))) {
      problems.push("POD_PALLET_COUNT_INVALID");
    }
    if (containers.some((container) => !container.lines.some((line) => line.selected))) {
      problems.push("POD_CONTAINER_NO_SELECTED_LINES");
    }
    return problems;
  }

  async function save() {
    setNotice(null);
    setLineErrors({});
    setContainerErrors({});
    const problems = localProblems();
    if (problems.length > 0 || !appointmentDate) {
      setNotice({ code: problems[0] ?? "POD_APPOINTMENT_INVALID", extra: problems.slice(1) });
      return;
    }
    const body = {
      fulfillmentCenterId: fcId,
      isaId: isaId.trim(),
      appointmentAt: appointmentDate.toISOString(),
      deliveryDateText: deliveryCustom ? deliveryText : null,
      containers: composerSelections(containers),
    };
    idempotency.current = idempotencyKeyFor(
      idempotency.current,
      JSON.stringify({ body, revision: seed?.revisionNo ?? 0 }),
      newIdempotencyKey,
    );
    setSaving(true);
    try {
      const saved = seed
        ? await revisePodDocument(seed.podId, {
            ...body,
            expectedRevision: seed.revisionNo,
            idempotencyKey: idempotency.current.key,
          })
        : await createPodDocument({ ...body, idempotencyKey: idempotency.current.key });
      router.push(`/pod/${encodeURIComponent(saved.id)}`);
      router.refresh();
    } catch (error) {
      setSaving(false);
      const code = error instanceof ApiClientError ? error.code : "POD_REQUEST_FAILED";
      const fieldErrors =
        error instanceof ApiClientError ? podFieldErrors(error.details) : [];
      const byLine: Record<string, string[]> = {};
      const byContainer: Record<string, string[]> = {};
      for (const fieldError of fieldErrors) {
        const lineId = lineIdForErrorPath(containers, fieldError.path);
        const containerId = containerIdForErrorPath(containers, fieldError.path);
        if (lineId) {
          byLine[lineId] = [...(byLine[lineId] ?? []), fieldError.code];
        } else if (containerId) {
          byContainer[containerId] = [...(byContainer[containerId] ?? []), fieldError.code];
        }
      }
      setLineErrors(byLine);
      setContainerErrors(byContainer);
      const codes = [...new Set(fieldErrors.map((item) => item.code))];
      setNotice({
        code: codes[0] ?? code,
        extra: codes.slice(1),
      });
    }
  }

  return (
    <div className="flex min-w-0 flex-col gap-4" data-pod-composer={isEdit ? "edit" : "create"}>
      <section className={POD_SECTION}>
        <h2 className="text-base font-semibold text-zinc-950">
          {t("i18n.pod.composer.fcSection")}
        </h2>
        {fcLocked ? (
          <div className="mt-3 flex flex-wrap items-center gap-3" data-pod-fc-locked="true">
            <span
              className="font-data border border-zinc-300 bg-zinc-50 px-3 py-2 text-sm font-semibold text-zinc-950"
              data-i18n-ignore="true"
              data-pod-fc-code={selectedFc?.code ?? ""}
            >
              {selectedFc?.code}
            </span>
            <span className="text-xs text-zinc-600">
              {isEdit
                ? t("i18n.pod.composer.fcLockedEdit")
                : t("i18n.pod.composer.fcLockedHint")}
            </span>
          </div>
        ) : (
          <div className="mt-3 grid gap-3 sm:grid-cols-2">
            <label className={POD_LABEL}>
              {t("i18n.pod.composer.fcSearch")}
              <input
                className={POD_INPUT}
                name="fcSearch"
                onChange={(event) => setFcQuery(event.target.value)}
                placeholder={t("i18n.pod.composer.fcSearchPlaceholder")}
                type="search"
                value={fcQuery}
              />
            </label>
            <label className={POD_LABEL}>
              {t("i18n.pod.fulfillmentCenter")}
              <select
                className={POD_INPUT}
                name="fulfillmentCenterId"
                onChange={(event) => {
                  setFcId(event.target.value);
                  setAddError(null);
                }}
                value={fcId}
              >
                <option value="">{t("i18n.pod.composer.fcChoose")}</option>
                {visibleFcs.map((fc) => (
                  <option key={fc.id} value={fc.id}>
                    {fc.code}
                  </option>
                ))}
              </select>
            </label>
          </div>
        )}
        {selectedFc ? (
          <p className="mt-2 break-words text-xs text-zinc-600" data-i18n-ignore="true">
            {selectedFc.printAddress}
          </p>
        ) : null}
        {allFcs.length === 0 ? (
          <p className="mt-2 text-sm text-amber-900" role="status">
            {t("i18n.pod.composer.noActiveFc")}
          </p>
        ) : null}
      </section>

      <section className={POD_SECTION}>
        <h2 className="text-base font-semibold text-zinc-950">
          {t("i18n.pod.composer.containersSection")}
        </h2>
        <form className="mt-3 flex flex-wrap items-end gap-3" onSubmit={addContainer}>
          <label className={`${POD_LABEL} min-w-[12rem] flex-1`}>
            {t("Container number")}
            <input
              autoCapitalize="characters"
              className={POD_INPUT}
              disabled={!fcId}
              name="containerNo"
              onChange={(event) => setContainerNo(event.target.value)}
              placeholder={t("Enter a container number")}
              value={containerNo}
            />
          </label>
          <button className={POD_PRIMARY} disabled={!fcId || adding} type="submit">
            {adding ? t("i18n.pod.composer.adding") : t("i18n.pod.composer.addContainer")}
          </button>
        </form>
        {addError ? (
          <p
            className="mt-2 border-l-4 border-red-700 bg-red-50 px-3 py-2 text-sm text-red-900"
            data-pod-add-error={addError}
            role="alert"
          >
            {t(composerMessageKey(addError))}
          </p>
        ) : null}
        {seed?.fallbackContainerNos.length ? (
          <p
            className="mt-2 border-l-4 border-amber-500 bg-amber-50 px-3 py-2 text-sm text-amber-950"
            role="status"
          >
            {format("i18n.pod.composer.candidatesFallback", {
              containers: seed.fallbackContainerNos.join(", "),
            })}
          </p>
        ) : null}
        {containers.length === 0 ? (
          <p className="mt-3 text-sm text-zinc-600">{t("i18n.pod.composer.noContainers")}</p>
        ) : null}
      </section>

      {containers.map((container) => (
        <ContainerCard
          container={container}
          errors={containerErrors[container.containerId] ?? []}
          key={container.containerId}
          lineErrors={lineErrors}
          onLineChange={(lineId, update) =>
            updateLine(container.containerId, lineId, update)
          }
          onPalletChange={(value) =>
            updateContainer(container.containerId, (item) => ({
              ...item,
              palletInput: value,
            }))
          }
          onRemove={() => removeContainer(container.containerId)}
          onSelectAll={(selected) =>
            updateContainer(container.containerId, (item) => ({
              ...item,
              lines: item.lines.map((line) => ({ ...line, selected })),
            }))
          }
        />
      ))}

      <section className={POD_SECTION}>
        <h2 className="text-base font-semibold text-zinc-950">
          {t("i18n.pod.composer.deliverySection")}
        </h2>
        <div className="mt-3 grid gap-3 md:grid-cols-3">
          <label className={POD_LABEL}>
            {t("i18n.pod.isa")}
            <input
              className={POD_INPUT}
              inputMode="numeric"
              maxLength={20}
              name="isaId"
              onChange={(event) => setIsaId(event.target.value)}
              placeholder={t("i18n.pod.composer.isaPlaceholder")}
              value={isaId}
            />
          </label>
          <label className={POD_LABEL}>
            {t("i18n.pod.appointment")}
            <input
              className={POD_INPUT}
              name="appointmentAt"
              onChange={(event) => setAppointment(event.target.value)}
              type="datetime-local"
              value={appointment}
            />
          </label>
          <div className={POD_LABEL}>
            <label className="flex flex-col gap-1" htmlFor="pod-delivery-text">
              {t("i18n.pod.deliveryText")}
            </label>
            <div className="flex min-w-0 gap-2">
              <input
                className={POD_INPUT}
                data-pod-delivery-custom={deliveryCustom ? "true" : "false"}
                id="pod-delivery-text"
                maxLength={40}
                name="deliveryDateText"
                onChange={(event) => {
                  setDeliveryCustom(true);
                  setDeliveryText(event.target.value);
                }}
                value={shownDeliveryText}
              />
              <button
                className={`${POD_SMALL} shrink-0 whitespace-nowrap`}
                disabled={!deliveryCustom}
                onClick={() => {
                  setDeliveryCustom(false);
                  setDeliveryText("");
                }}
                type="button"
              >
                {t("i18n.pod.composer.restoreDefault")}
              </button>
            </div>
            <span className="font-normal text-zinc-600">
              {deliveryCustom
                ? t("i18n.pod.composer.deliveryCustomHint")
                : t("i18n.pod.composer.deliveryDefaultHint")}
            </span>
          </div>
        </div>
      </section>

      <section
        className="border border-zinc-200 bg-white p-4 shadow-sm sm:sticky sm:bottom-0 sm:z-10"
        data-pod-totals="true"
      >
        <div className="flex flex-wrap items-center justify-between gap-3">
          <dl className="flex flex-wrap gap-x-6 gap-y-1 text-sm">
            <div className="flex gap-2">
              <dt className="text-zinc-600">{t("i18n.pod.totalPallets")}</dt>
              <dd className="font-data font-semibold text-zinc-950" data-pod-total-pallets={totals.pallets}>
                {totals.pallets}
              </dd>
            </div>
            <div className="flex gap-2">
              <dt className="text-zinc-600">{t("i18n.pod.totalCartons")}</dt>
              <dd className="font-data font-semibold text-zinc-950" data-pod-total-cartons={totals.cartons}>
                {totals.cartons}
              </dd>
            </div>
            <div className="flex gap-2">
              <dt className="text-zinc-600">{t("i18n.pod.composer.selectedLines")}</dt>
              <dd className="font-data font-semibold text-zinc-950" data-pod-selected-lines={totals.selectedLines}>
                {format("i18n.pod.composer.selectedOf", {
                  selected: totals.selectedLines,
                  total: totals.lines,
                })}
              </dd>
            </div>
          </dl>
          <div className="flex flex-wrap gap-2">
            <Link className={POD_SECONDARY} href={seed ? `/pod/${seed.podId}` : "/pod"}>
              {t("Cancel")}
            </Link>
            <button
              className={POD_PRIMARY}
              data-pod-save="true"
              disabled={saving}
              onClick={() => void save()}
              type="button"
            >
              {saving
                ? t("i18n.pod.composer.saving")
                : isEdit
                  ? t("i18n.pod.composer.saveRevision")
                  : t("i18n.pod.composer.save")}
            </button>
          </div>
        </div>
        <p className="mt-2 text-xs text-zinc-600">{t("i18n.pod.composer.totalsHint")}</p>
        {notice ? (
          <div
            className="mt-3 border-l-4 border-red-700 bg-red-50 px-3 py-2 text-sm text-red-900"
            data-pod-save-error={notice.code}
            role="alert"
          >
            <p>{t(composerMessageKey(notice.code))}</p>
            {notice.extra?.map((code) => (
              <p key={code}>{t(composerMessageKey(code))}</p>
            ))}
            {notice.code === "POD_REVISION_CONFLICT" ? (
              <button
                className={`${POD_SMALL} mt-2`}
                onClick={() => window.location.reload()}
                type="button"
              >
                {t("i18n.pod.composer.reload")}
              </button>
            ) : null}
          </div>
        ) : null}
      </section>
    </div>
  );
}

function composerMessageKey(code: string) {
  if (code === "POD_FC_REQUIRED") return "i18n.pod.error.fcRequired" as const;
  if (code === "POD_CONTAINER_NO_REQUIRED") return "i18n.pod.error.containerNoRequired" as const;
  return podErrorKey(code);
}

function ContainerCard({
  container,
  errors,
  lineErrors,
  onLineChange,
  onPalletChange,
  onRemove,
  onSelectAll,
}: {
  container: ComposerContainer;
  errors: string[];
  lineErrors: Record<string, string[]>;
  onLineChange: (lineId: string, update: (line: ComposerLine) => ComposerLine) => void;
  onPalletChange: (value: string) => void;
  onRemove: () => void;
  onSelectAll: (selected: boolean) => void;
}) {
  const { format, t } = useI18n();
  const adjusted = palletAdjusted(container);
  const validPallets = palletInputValid(container);
  const selected = container.lines.filter((line) => line.selected).length;
  const allSelected = selected === container.lines.length;

  return (
    <section
      className={POD_SECTION}
      data-pod-container={container.containerNo}
    >
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="min-w-0">
          <h3
            className="font-data break-all text-lg font-semibold text-zinc-950"
            data-i18n-ignore="true"
          >
            {container.containerNo}
          </h3>
          <dl className="mt-1 flex flex-wrap gap-x-4 gap-y-1 text-xs text-zinc-600">
            <div className="flex gap-1">
              <dt>{t("i18n.pod.composer.systemPallets")}</dt>
              <dd className="font-data font-semibold text-zinc-950" data-pod-system-pallets={container.systemPallets}>
                {container.systemPallets}
              </dd>
            </div>
            <div className="flex gap-1">
              <dt>{t("i18n.pod.composer.usedPallets")}</dt>
              <dd className="font-data font-semibold text-zinc-950" data-pod-used-pallets={container.usedPallets}>
                {container.usedPallets}
              </dd>
            </div>
            <div className="flex gap-1">
              <dt>{t("i18n.pod.composer.defaultPallets")}</dt>
              <dd className="font-data font-semibold text-zinc-950" data-pod-default-pallets={container.defaultPallets}>
                {container.defaultPallets}
              </dd>
            </div>
          </dl>
        </div>
        <div className="flex flex-wrap items-end gap-2">
          <label className={`${POD_LABEL} w-32`}>
            {t("Pallets")}
            <input
              aria-invalid={!validPallets}
              className={POD_INPUT}
              inputMode="numeric"
              name={`pallets-${container.containerNo}`}
              onChange={(event) => onPalletChange(event.target.value)}
              value={container.palletInput}
            />
          </label>
          <button className={POD_SMALL} onClick={onRemove} type="button">
            {t("i18n.pod.composer.removeContainer")}
          </button>
        </div>
      </div>
      {adjusted ? (
        <p
          className="mt-2 inline-flex border border-amber-400 bg-amber-100 px-2 py-1 text-xs font-semibold text-amber-950"
          data-pod-pallet-adjusted="true"
        >
          {format("i18n.pod.composer.palletAdjusted", {
            value: container.palletInput.trim(),
            defaultValue: container.defaultPallets,
          })}
        </p>
      ) : null}
      {!validPallets ? (
        <p className="mt-2 text-sm text-red-700" role="alert">
          {t("i18n.pod.error.palletCountInvalid")}
        </p>
      ) : null}
      {errors.map((code) => (
        <p className="mt-2 text-sm text-red-700" data-pod-container-error={code} key={code} role="alert">
          {t(podErrorKey(code))}
        </p>
      ))}

      <div className="mt-3 flex flex-wrap items-center justify-between gap-2 text-xs text-zinc-600">
        <label className="inline-flex min-h-9 items-center gap-2 font-semibold text-zinc-700">
          <input
            checked={allSelected}
            className="h-4 w-4"
            onChange={(event) => onSelectAll(event.target.checked)}
            type="checkbox"
          />
          {t("i18n.pod.composer.selectAll")}
        </label>
        <span>
          {format("i18n.pod.composer.selectedOf", {
            selected,
            total: container.lines.length,
          })}
        </span>
      </div>

      <div
        className="mt-2 max-h-[70vh] overflow-auto border border-zinc-200"
        data-pod-lines-scroll="true"
      >
        <table className="w-full min-w-[760px] border-collapse text-sm">
          <thead className="sticky top-0 z-[1] bg-zinc-100 text-left text-xs font-semibold text-zinc-700">
            <tr>
              <th className="w-10 px-2 py-2">
                <span className="sr-only">{t("i18n.pod.composer.include")}</span>
              </th>
              <th className="w-12 px-2 py-2">{t("i18n.pod.composer.lineNo")}</th>
              <th className="px-2 py-2">{t("i18n.pod.fba")}</th>
              <th className="px-2 py-2">{t("i18n.pod.reference")}</th>
              <th className="w-24 px-2 py-2">{t("Cartons")}</th>
              <th className="w-28 px-2 py-2">{t("i18n.pod.weightKg")}</th>
              <th className="px-2 py-2">{t("i18n.pod.composer.warnings")}</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-zinc-200">
            {container.lines.map((line) => (
              <LineRow
                errors={lineErrors[line.containerLineId] ?? []}
                key={line.containerLineId}
                line={line}
                onChange={(update) => onLineChange(line.containerLineId, update)}
              />
            ))}
          </tbody>
        </table>
      </div>
    </section>
  );
}

function LineRow({
  errors,
  line,
  onChange,
}: {
  errors: string[];
  line: ComposerLine;
  onChange: (update: (line: ComposerLine) => ComposerLine) => void;
}) {
  const { format, t } = useI18n();
  const warnings = composerLineWarnings(line);
  const fbaEditable = lineFbaEditable(line);
  const setField = (field: ComposerField, value: string) =>
    onChange((current) => ({ ...current, edit: { ...current.edit, [field]: value } }));
  const lineLabel = format("i18n.pod.composer.lineLabel", { line: line.lineNo });

  return (
    <tr
      className={line.selected ? "align-top" : "align-top bg-zinc-50 text-zinc-500"}
      data-pod-line={line.lineNo}
      data-pod-line-selected={line.selected ? "true" : "false"}
    >
      <td className="px-2 py-2">
        <input
          aria-label={format("i18n.pod.composer.includeLine", { line: line.lineNo })}
          checked={line.selected}
          className="h-5 w-5"
          onChange={(event) =>
            onChange((current) => ({ ...current, selected: event.target.checked }))
          }
          type="checkbox"
        />
      </td>
      <td className="font-data px-2 py-2 text-zinc-700">{line.lineNo}</td>
      <td className="px-2 py-2">
        {fbaEditable ? (
          <EditableCell
            changed={lineFieldChanged(line, "fbaShipmentId")}
            label={format("i18n.pod.composer.lineFieldLabel", { line: lineLabel, field: t("i18n.pod.fba") })}
            name="fbaShipmentId"
            onChange={(value) => setField("fbaShipmentId", value)}
            source={line.source.fbaShipmentId}
            value={line.edit.fbaShipmentId}
          />
        ) : (
          <span className="font-data break-all" data-i18n-ignore="true">
            {line.source.fbaShipmentId}
          </span>
        )}
      </td>
      <td className="px-2 py-2">
        <EditableCell
          changed={lineFieldChanged(line, "referenceNo")}
          label={format("i18n.pod.composer.lineFieldLabel", { line: lineLabel, field: t("i18n.pod.reference") })}
          name="referenceNo"
          onChange={(value) => setField("referenceNo", value)}
          source={line.source.referenceNo}
          value={line.edit.referenceNo}
        />
      </td>
      <td className="px-2 py-2">
        <EditableCell
          changed={lineFieldChanged(line, "cartons")}
          inputMode="numeric"
          label={format("i18n.pod.composer.lineFieldLabel", { line: lineLabel, field: t("Cartons") })}
          name="cartons"
          onChange={(value) => setField("cartons", value)}
          source={line.source.cartons === null ? null : String(line.source.cartons)}
          value={line.edit.cartons}
        />
      </td>
      <td className="px-2 py-2">
        <EditableCell
          changed={lineFieldChanged(line, "weightKg")}
          inputMode="decimal"
          label={format("i18n.pod.composer.lineFieldLabel", { line: lineLabel, field: t("i18n.pod.weightKg") })}
          name="weightKg"
          onChange={(value) => setField("weightKg", value)}
          source={line.source.weightKg}
          value={line.edit.weightKg}
        />
      </td>
      <td className="px-2 py-2">
        <div className="flex flex-wrap gap-1">
          {warnings.map((warning) => (
            <WarningChip
              key={`${warning.code}-${warning.field ?? ""}-${warning.podNumbers?.join(",") ?? ""}`}
              warning={warning}
            />
          ))}
          {errors.map((code) => (
            <span
              className="border border-red-300 bg-red-50 px-1.5 py-0.5 text-xs font-semibold text-red-800"
              data-pod-line-error={code}
              key={code}
            >
              {t(podErrorKey(code))}
            </span>
          ))}
        </div>
      </td>
    </tr>
  );
}

function EditableCell({
  changed,
  inputMode,
  label,
  name,
  onChange,
  source,
  value,
}: {
  changed: boolean;
  inputMode?: "decimal" | "numeric";
  label: string;
  name: string;
  onChange: (value: string) => void;
  source: string | null;
  value: string;
}) {
  const { format, t } = useI18n();
  return (
    <div className="flex min-w-0 flex-col gap-1" data-pod-field={name} data-pod-field-changed={changed ? "true" : "false"}>
      <input
        aria-label={label}
        className={`${POD_CELL_INPUT} ${changed ? "border-amber-400 bg-amber-50" : ""}`}
        inputMode={inputMode}
        onChange={(event) => onChange(event.target.value)}
        value={value}
      />
      {changed ? (
        <span className="text-[11px] text-amber-900">
          {source === null
            ? t("i18n.pod.composer.sourceEmpty")
            : format("i18n.pod.composer.sourceValue", { value: source })}
        </span>
      ) : null}
    </div>
  );
}

export function WarningChip({ warning }: { warning: PodLineWarning }) {
  const translator = useI18n();
  const { t } = translator;
  const merged = mergedCellIssueText(warning, translator);
  if (merged !== null) {
    return (
      <span
        className="border border-amber-300 bg-amber-50 px-1.5 py-0.5 text-xs font-semibold text-amber-950"
        data-pod-warning={warning.code}
        data-pod-warning-field={warning.field}
      >
        {merged}
      </span>
    );
  }
  if (warning.code === "POD_FBA_ON_OTHER_POD") {
    return (
      <span
        className="inline-flex flex-wrap items-center gap-1 border border-amber-400 bg-amber-50 px-1.5 py-0.5 text-xs font-semibold text-amber-950"
        data-pod-warning={warning.code}
      >
        {t("i18n.pod.warning.fbaOnOtherPod")}
        {(warning.podNumbers ?? []).map((podNumber) => (
          <Link
            className="font-data underline"
            data-i18n-ignore="true"
            href={`/pod?podNumber=${encodeURIComponent(podNumber)}`}
            key={podNumber}
          >
            {podNumber}
          </Link>
        ))}
      </span>
    );
  }
  return (
    <span
      className="border border-amber-300 bg-amber-50 px-1.5 py-0.5 text-xs font-semibold text-amber-950"
      data-pod-warning={warning.code}
    >
      {t(podWarningKey(warning.code))}
    </span>
  );
}
