"use client";

import { useRef, useState, useTransition, type FormEvent } from "react";
import { useI18n } from "@/components/i18n/i18n-provider";
import {
  ApiClientError,
  confirmFulfillmentCenterImport,
  createFulfillmentCenter,
  deleteFulfillmentCenter,
  listFulfillmentCenters,
  previewFulfillmentCenterImport,
  setFulfillmentCenterActive,
  updateFulfillmentCenter,
  type FulfillmentCenterImportPreviewRow,
  type FulfillmentCenterImportResponse,
  type FulfillmentCenterImportResultRow,
  type FulfillmentCenterListResponse,
  type FulfillmentCenterResponse,
  type FulfillmentCenterStatusFilter,
} from "@/lib/api-client";
import type { MessageKey } from "@/lib/i18n/catalog";
import { useClientHydrated } from "@/lib/use-client-hydrated";
import {
  canConfirmImport,
  importRowResultKey,
  importRowStatusKey,
  importRowTone,
  sourceLabelKey,
  warehouseListErrorKey,
  type ImportRowTone,
} from "./warehouse-list-flow";

type Notice = { tone: "danger" | "success"; text: string; code?: string };
type Editor = { mode: "create" } | { mode: "edit"; item: FulfillmentCenterResponse };
type PendingAction = { id: string; kind: "deactivate" | "delete" };

const INPUT_CLASS =
  "min-h-10 w-full border border-zinc-300 bg-white px-3 text-sm text-zinc-950 focus:border-teal-700 focus:outline-none";
const PRIMARY_BUTTON =
  "inline-flex min-h-10 items-center justify-center border border-teal-700 bg-teal-700 px-4 text-sm font-semibold text-white hover:bg-teal-800 disabled:cursor-not-allowed disabled:opacity-60";
const SECONDARY_BUTTON =
  "inline-flex min-h-10 items-center justify-center border border-zinc-300 bg-white px-4 text-sm font-semibold text-zinc-950 hover:bg-zinc-50 disabled:cursor-not-allowed disabled:opacity-60";
const DANGER_BUTTON =
  "inline-flex min-h-9 items-center justify-center border border-red-700 bg-red-700 px-3 text-xs font-semibold text-white hover:bg-red-800 disabled:opacity-60";
const SMALL_BUTTON =
  "inline-flex min-h-9 items-center justify-center border border-zinc-300 bg-white px-3 text-xs font-semibold text-zinc-950 hover:bg-zinc-50 disabled:opacity-60";

export function WarehouseListPanel({
  canManage,
  initial,
}: {
  canManage: boolean;
  initial: FulfillmentCenterListResponse;
}) {
  const { format, t } = useI18n();
  const isHydrated = useClientHydrated();
  const [items, setItems] = useState(initial.items);
  const [query, setQuery] = useState("");
  const [status, setStatus] = useState<FulfillmentCenterStatusFilter>("all");
  const [notice, setNotice] = useState<Notice | null>(null);
  const [editor, setEditor] = useState<Editor | null>(null);
  const [pending, setPending] = useState<PendingAction | null>(null);
  const [showImport, setShowImport] = useState(false);
  const [isBusy, startTransition] = useTransition();

  function errorNotice(error: unknown): Notice {
    const code = error instanceof ApiClientError ? error.code : undefined;
    return { tone: "danger", text: t(warehouseListErrorKey(code)), code };
  }

  async function reload(nextQuery = query, nextStatus = status) {
    const response = await listFulfillmentCenters({
      q: nextQuery,
      status: nextStatus,
    });
    setItems(response.items);
  }

  function run(task: () => Promise<void>) {
    startTransition(() => {
      void (async () => {
        try {
          await task();
        } catch (error) {
          setNotice(errorNotice(error));
        }
      })();
    });
  }

  function search(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setNotice(null);
    run(() => reload());
  }

  function act(item: FulfillmentCenterResponse, kind: "activate" | "deactivate" | "delete") {
    setPending(null);
    run(async () => {
      if (kind === "delete") {
        await deleteFulfillmentCenter(item.id);
        setNotice({
          tone: "success",
          text: format("i18n.pod.warehouseList.deleted", { code: item.code }),
        });
      } else {
        await setFulfillmentCenterActive(item.id, kind === "activate");
        setNotice({
          tone: "success",
          text: format(
            kind === "activate"
              ? "i18n.pod.warehouseList.activated"
              : "i18n.pod.warehouseList.deactivated",
            { code: item.code },
          ),
        });
      }
      await reload();
    });
  }

  return (
    <>
      <section className="border border-zinc-200 bg-white p-5 shadow-sm">
        <div className="flex flex-wrap items-end justify-between gap-3">
          <form
            className="flex min-w-0 flex-1 flex-wrap items-end gap-3"
            onSubmit={search}
            role="search"
          >
            <label className="flex min-w-[12rem] flex-1 flex-col gap-1 text-xs font-semibold text-zinc-700">
              {t("i18n.pod.warehouseList.searchLabel")}
              <input
                className={INPUT_CLASS}
                name="q"
                onChange={(event) => setQuery(event.target.value)}
                type="search"
                value={query}
              />
            </label>
            <label className="flex w-full flex-col gap-1 text-xs font-semibold text-zinc-700 sm:w-44">
              {t("Status")}
              <select
                className={INPUT_CLASS}
                name="status"
                onChange={(event) =>
                  setStatus(event.target.value as FulfillmentCenterStatusFilter)
                }
                value={status}
              >
                <option value="all">{t("All statuses")}</option>
                <option value="active">{t("Active")}</option>
                <option value="inactive">{t("Inactive")}</option>
              </select>
            </label>
            <button className={SECONDARY_BUTTON} disabled={!isHydrated || isBusy} type="submit">
              {t("i18n.pod.warehouseList.searchAction")}
            </button>
          </form>
          {canManage ? (
            <div className="flex flex-wrap gap-2">
              <button
                className={PRIMARY_BUTTON}
                disabled={!isHydrated}
                onClick={() => {
                  setNotice(null);
                  setEditor({ mode: "create" });
                }}
                type="button"
              >
                {t("i18n.pod.warehouseList.add")}
              </button>
              <button
                className={SECONDARY_BUTTON}
                disabled={!isHydrated}
                onClick={() => setShowImport((value) => !value)}
                type="button"
              >
                {t("i18n.pod.warehouseList.import")}
              </button>
            </div>
          ) : null}
        </div>
        {!canManage ? (
          <p className="mt-3 text-sm text-zinc-600">{t("i18n.pod.warehouseList.readOnly")}</p>
        ) : null}
      </section>

      {notice ? (
        <p
          aria-live="polite"
          className={
            notice.tone === "success"
              ? "border-l-4 border-teal-700 bg-teal-50 px-4 py-3 text-sm text-teal-950"
              : "border-l-4 border-red-700 bg-red-50 px-4 py-3 text-sm text-red-950"
          }
          data-fc-notice={notice.tone}
          role={notice.tone === "danger" ? "alert" : "status"}
        >
          {notice.text}
          {notice.code ? (
            <span className="ml-2 text-xs font-semibold uppercase" data-i18n-ignore="true">
              {notice.code}
            </span>
          ) : null}
        </p>
      ) : null}

      {editor ? (
        <FulfillmentCenterEditor
          editor={editor}
          key={editor.mode === "edit" ? editor.item.id : "create"}
          onCancel={() => setEditor(null)}
          onSaved={async (saved) => {
            setEditor(null);
            setNotice({
              tone: "success",
              text: format("i18n.pod.warehouseList.saved", { code: saved.code }),
            });
            await reload();
          }}
        />
      ) : null}

      {showImport && canManage ? (
        <WarehouseListImport
          onClose={() => setShowImport(false)}
          onConfirmed={() => reload()}
        />
      ) : null}

      <section className="border border-zinc-200 bg-white shadow-sm">
        <div className="flex items-center justify-between border-b border-zinc-200 px-5 py-3">
          <h2 className="text-base font-semibold text-zinc-950">
            {t("i18n.pod.warehouseList.title")}
          </h2>
          <p className="text-sm text-zinc-600" data-fc-count={items.length}>
            {format("i18n.pod.warehouseList.count", { count: items.length })}
          </p>
        </div>
        {items.length === 0 ? (
          <p className="px-5 py-8 text-sm text-zinc-600" data-fc-empty="true">
            {query.trim() || status !== "all"
              ? t("i18n.pod.warehouseList.noMatches")
              : t("i18n.pod.warehouseList.empty")}
          </p>
        ) : (
          <div className="overflow-x-auto">
            <table
              aria-label={t("i18n.pod.warehouseList.tableLabel")}
              className="w-full min-w-[760px] border-collapse text-left text-sm"
            >
              <thead className="bg-zinc-50 text-xs uppercase text-zinc-600">
                <tr>
                  <th className="px-4 py-3">{t("Code")}</th>
                  <th className="px-4 py-3">{t("i18n.pod.warehouseList.address")}</th>
                  <th className="px-4 py-3">{t("i18n.pod.warehouseList.postalCode")}</th>
                  <th className="px-4 py-3">{t("Status")}</th>
                  <th className="px-4 py-3">{t("Source")}</th>
                  {canManage ? <th className="px-4 py-3">{t("Actions")}</th> : null}
                </tr>
              </thead>
              <tbody>
                {items.map((item) => (
                  <tr
                    className="border-t border-zinc-200 align-top"
                    data-fc-active={item.active ? "true" : "false"}
                    data-fc-row={item.code}
                    key={item.id}
                  >
                    <td className="px-4 py-3 font-data font-semibold" data-i18n-ignore="true">
                      {item.code}
                    </td>
                    <td className="px-4 py-3">
                      <p data-i18n-ignore="true">{item.address}</p>
                      <p className="mt-1 text-xs text-zinc-500">
                        {t("i18n.pod.warehouseList.printAddress")}{" "}
                        <span data-i18n-ignore="true">{item.printAddress}</span>
                      </p>
                    </td>
                    <td className="whitespace-nowrap px-4 py-3 font-data" data-i18n-ignore="true">
                      {item.postalCode}
                    </td>
                    <td className="px-4 py-3">
                      <span
                        className={
                          item.active
                            ? "inline-flex border border-teal-200 bg-teal-50 px-2 py-0.5 text-xs font-semibold text-teal-900"
                            : "inline-flex border border-zinc-300 bg-zinc-100 px-2 py-0.5 text-xs font-semibold text-zinc-700"
                        }
                      >
                        {item.active ? t("Active") : t("Inactive")}
                      </span>
                    </td>
                    <td className="px-4 py-3 text-zinc-700">{t(sourceLabelKey(item.source))}</td>
                    {canManage ? (
                      <td className="px-4 py-3">
                        {pending?.id === item.id ? (
                          <div className="flex max-w-xs flex-col gap-2" data-fc-confirm={pending.kind}>
                            <p className="text-xs text-zinc-800">
                              {format(
                                pending.kind === "delete"
                                  ? "i18n.pod.warehouseList.confirmDelete"
                                  : "i18n.pod.warehouseList.confirmDeactivate",
                                { code: item.code },
                              )}
                            </p>
                            <div className="flex flex-wrap gap-2">
                              <button
                                className={DANGER_BUTTON}
                                disabled={isBusy}
                                onClick={() => act(item, pending.kind)}
                                type="button"
                              >
                                {pending.kind === "delete"
                                  ? t("Delete")
                                  : t("i18n.pod.warehouseList.deactivate")}
                              </button>
                              <button
                                className={SMALL_BUTTON}
                                onClick={() => setPending(null)}
                                type="button"
                              >
                                {t("Cancel")}
                              </button>
                            </div>
                          </div>
                        ) : (
                          <div className="flex flex-wrap gap-2">
                            <button
                              className={SMALL_BUTTON}
                              disabled={!isHydrated || isBusy}
                              onClick={() => {
                                setNotice(null);
                                setEditor({ mode: "edit", item });
                              }}
                              type="button"
                            >
                              {t("Edit")}
                            </button>
                            {item.active ? (
                              <button
                                className={SMALL_BUTTON}
                                disabled={!isHydrated || isBusy}
                                onClick={() => setPending({ id: item.id, kind: "deactivate" })}
                                type="button"
                              >
                                {t("i18n.pod.warehouseList.deactivate")}
                              </button>
                            ) : (
                              <button
                                className={SMALL_BUTTON}
                                disabled={!isHydrated || isBusy}
                                onClick={() => act(item, "activate")}
                                type="button"
                              >
                                {t("i18n.pod.warehouseList.activate")}
                              </button>
                            )}
                            <button
                              className={SMALL_BUTTON}
                              disabled={!isHydrated || isBusy}
                              onClick={() => setPending({ id: item.id, kind: "delete" })}
                              type="button"
                            >
                              {t("Delete")}
                            </button>
                          </div>
                        )}
                      </td>
                    ) : null}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>
    </>
  );
}

function FulfillmentCenterEditor({
  editor,
  onCancel,
  onSaved,
}: {
  editor: Editor;
  onCancel: () => void;
  onSaved: (saved: FulfillmentCenterResponse) => Promise<void>;
}) {
  const { t } = useI18n();
  const initial = editor.mode === "edit" ? editor.item : null;
  const [code, setCode] = useState(initial?.code ?? "");
  const [address, setAddress] = useState(initial?.address ?? "");
  const [postalCode, setPostalCode] = useState(initial?.postalCode ?? "");
  const [error, setError] = useState<{ key: MessageKey; code?: string } | null>(null);
  const [isSaving, startTransition] = useTransition();

  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setError(null);
    startTransition(() => {
      void (async () => {
        try {
          const body = { address, code, postalCode };
          const saved =
            editor.mode === "edit"
              ? await updateFulfillmentCenter(editor.item.id, body)
              : await createFulfillmentCenter(body);
          await onSaved(saved);
        } catch (failure) {
          const failureCode = failure instanceof ApiClientError ? failure.code : undefined;
          setError({ key: warehouseListErrorKey(failureCode), code: failureCode });
        }
      })();
    });
  }

  return (
    <section
      className="border border-zinc-200 bg-white p-5 shadow-sm"
      data-fc-editor={editor.mode}
    >
      <h2 className="text-base font-semibold text-zinc-950">
        {editor.mode === "edit"
          ? t("i18n.pod.warehouseList.editTitle")
          : t("i18n.pod.warehouseList.createTitle")}
      </h2>
      <form className="mt-4 grid gap-4 md:grid-cols-[10rem_1fr_10rem]" onSubmit={submit}>
        <div className="flex flex-col gap-1">
          <label className="flex flex-col gap-1 text-xs font-semibold text-zinc-700">
            {t("Code")}
            <input
              autoComplete="off"
              className={`${INPUT_CLASS} font-data uppercase`}
              maxLength={10}
              aria-describedby="fc-code-hint"
              name="code"
              onChange={(event) => setCode(event.target.value)}
              required
              value={code}
            />
          </label>
          <p className="text-xs text-zinc-500" id="fc-code-hint">
            {t("i18n.pod.warehouseList.codeHint")}
          </p>
        </div>
        <div className="flex flex-col gap-1">
          <label className="flex flex-col gap-1 text-xs font-semibold text-zinc-700">
            {t("i18n.pod.warehouseList.address")}
            <input
              autoComplete="off"
              className={INPUT_CLASS}
              maxLength={200}
              aria-describedby="fc-address-hint"
              name="address"
              onChange={(event) => setAddress(event.target.value)}
              required
              value={address}
            />
          </label>
          <p className="text-xs text-zinc-500" id="fc-address-hint">
            {t("i18n.pod.warehouseList.addressHint")}
          </p>
        </div>
        <div className="flex flex-col gap-1">
          <label className="flex flex-col gap-1 text-xs font-semibold text-zinc-700">
            {t("i18n.pod.warehouseList.postalCode")}
            <input
              autoComplete="off"
              className={`${INPUT_CLASS} font-data uppercase`}
              maxLength={7}
              aria-describedby="fc-postalCode-hint"
              name="postalCode"
              onChange={(event) => setPostalCode(event.target.value)}
              required
              value={postalCode}
            />
          </label>
          <p className="text-xs text-zinc-500" id="fc-postalCode-hint">
            {t("i18n.pod.warehouseList.postalCodeHint")}
          </p>
        </div>
        {error ? (
          <p
            className="border-l-4 border-red-700 bg-red-50 px-4 py-3 text-sm text-red-950 md:col-span-3"
            data-fc-editor-error={error.code ?? ""}
            role="alert"
          >
            {t(error.key)}
          </p>
        ) : null}
        <div className="flex flex-wrap gap-2 md:col-span-3">
          <button className={PRIMARY_BUTTON} disabled={isSaving} type="submit">
            {isSaving ? t("Saving") : t("Save")}
          </button>
          <button className={SECONDARY_BUTTON} onClick={onCancel} type="button">
            {t("Cancel")}
          </button>
        </div>
      </form>
    </section>
  );
}

const TONE_CLASS: Record<ImportRowTone, string> = {
  danger: "border-red-200 bg-red-50 text-red-900",
  neutral: "border-zinc-300 bg-zinc-100 text-zinc-700",
  success: "border-teal-200 bg-teal-50 text-teal-900",
  warning: "border-amber-300 bg-amber-50 text-amber-900",
};

function WarehouseListImport({
  onClose,
  onConfirmed,
}: {
  onClose: () => void;
  onConfirmed: () => Promise<void>;
}) {
  const { format, t } = useI18n();
  const fileInput = useRef<HTMLInputElement>(null);
  const [preview, setPreview] = useState<FulfillmentCenterImportResponse | null>(null);
  const [error, setError] = useState<{ key: MessageKey; code?: string } | null>(null);
  const [phase, setPhase] = useState<"confirming" | "idle" | "previewing">("idle");

  function fail(failure: unknown) {
    const code = failure instanceof ApiClientError ? failure.code : undefined;
    setError({ key: warehouseListErrorKey(code), code });
  }

  async function runPreview(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setError(null);
    setPreview(null);
    const file = fileInput.current?.files?.[0];
    if (!file) {
      setError({ key: warehouseListErrorKey("FC_IMPORT_FILE_REQUIRED") });
      return;
    }
    setPhase("previewing");
    try {
      setPreview(await previewFulfillmentCenterImport(file));
    } catch (failure) {
      fail(failure);
    } finally {
      setPhase("idle");
    }
  }

  async function runConfirm() {
    if (!preview) {
      return;
    }
    setError(null);
    setPhase("confirming");
    try {
      setPreview(await confirmFulfillmentCenterImport(preview.id));
      await onConfirmed();
    } catch (failure) {
      fail(failure);
    } finally {
      setPhase("idle");
    }
  }

  const confirmed = preview?.status === "CONFIRMED";
  const rows: Array<FulfillmentCenterImportResultRow & Partial<FulfillmentCenterImportPreviewRow>> =
    confirmed ? (preview?.resultRows ?? []) : (preview?.previewRows ?? []);

  return (
    <section className="border border-zinc-200 bg-white p-5 shadow-sm" data-fc-import="true">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h2 className="text-base font-semibold text-zinc-950">
            {t("i18n.pod.warehouseList.importTitle")}
          </h2>
          <p className="mt-2 max-w-3xl text-sm leading-6 text-zinc-600">
            {t("i18n.pod.warehouseList.importDescription")}
          </p>
        </div>
        <button className={SECONDARY_BUTTON} onClick={onClose} type="button">
          {t("Close")}
        </button>
      </div>

      <form className="mt-4 flex flex-wrap items-end gap-3" onSubmit={runPreview}>
        <label className="flex min-w-0 flex-1 flex-col gap-1 text-xs font-semibold text-zinc-700">
          {t("i18n.pod.warehouseList.importFile")}
          <input
            accept=".xlsx,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"
            className="min-h-10 w-full border border-zinc-300 bg-white px-3 py-2 text-sm"
            name="file"
            onChange={() => {
              setPreview(null);
              setError(null);
            }}
            ref={fileInput}
            type="file"
          />
        </label>
        <button className={SECONDARY_BUTTON} disabled={phase !== "idle"} type="submit">
          {phase === "previewing"
            ? t("i18n.pod.warehouseList.previewing")
            : t("i18n.pod.warehouseList.previewAction")}
        </button>
      </form>

      {error ? (
        <p
          className="mt-4 border-l-4 border-red-700 bg-red-50 px-4 py-3 text-sm text-red-950"
          data-fc-import-error={error.code ?? ""}
          role="alert"
        >
          {t(error.key)}
        </p>
      ) : null}

      {preview ? (
        <div className="mt-4" data-fc-import-status={preview.status}>
          <p className="text-sm font-semibold text-zinc-950" data-fc-import-summary="true">
            {format("i18n.pod.warehouseList.importSummary", {
              conflict: preview.counts.conflictCount,
              invalid: preview.counts.invalidCount,
              new: preview.counts.newCount,
              rows: preview.counts.rowCount,
              same: preview.counts.sameCount,
            })}
          </p>
          {confirmed ? (
            <p
              className="mt-2 border-l-4 border-teal-700 bg-teal-50 px-4 py-3 text-sm text-teal-950"
              data-fc-import-result={preview.createdCount}
              role="status"
            >
              {preview.alreadyConfirmed
                ? t("i18n.pod.warehouseList.importAlreadyConfirmed")
                : format("i18n.pod.warehouseList.importConfirmed", {
                    count: preview.createdCount,
                  })}
            </p>
          ) : (
            <div className="mt-3 flex flex-wrap items-center gap-3">
              <button
                className={PRIMARY_BUTTON}
                disabled={!canConfirmImport(preview) || phase !== "idle"}
                onClick={() => void runConfirm()}
                type="button"
              >
                {phase === "confirming"
                  ? t("i18n.pod.warehouseList.confirming")
                  : format("i18n.pod.warehouseList.confirmImport", {
                      count: preview.counts.newCount,
                    })}
              </button>
              {!canConfirmImport(preview) ? (
                <p className="text-sm text-zinc-600">{t("i18n.pod.warehouseList.importNothingNew")}</p>
              ) : null}
            </div>
          )}
          <div className="mt-4 overflow-x-auto">
            <table
              aria-label={t("i18n.pod.warehouseList.importTableLabel")}
              className="w-full min-w-[640px] border-collapse text-left text-sm"
            >
              <thead className="bg-zinc-50 text-xs uppercase text-zinc-600">
                <tr>
                  <th className="px-3 py-2">{t("i18n.pod.warehouseList.row")}</th>
                  <th className="px-3 py-2">{t("Code")}</th>
                  {!confirmed ? (
                    <>
                      <th className="px-3 py-2">{t("i18n.pod.warehouseList.address")}</th>
                      <th className="px-3 py-2">{t("i18n.pod.warehouseList.postalCode")}</th>
                    </>
                  ) : null}
                  <th className="px-3 py-2">{t("Status")}</th>
                  <th className="px-3 py-2">{t("i18n.pod.warehouseList.result")}</th>
                </tr>
              </thead>
              <tbody>
                {rows.map((row) => (
                  <tr
                    className="border-t border-zinc-200 align-top"
                    data-fc-import-row={row.code}
                    data-fc-import-row-status={row.status}
                    key={row.rowNo}
                  >
                    <td className="px-3 py-2 font-data" data-i18n-ignore="true">{row.rowNo}</td>
                    <td className="px-3 py-2 font-data font-semibold" data-i18n-ignore="true">
                      {row.code}
                    </td>
                    {!confirmed ? (
                      <>
                        <td className="px-3 py-2" data-i18n-ignore="true">{row.address}</td>
                        <td className="whitespace-nowrap px-3 py-2 font-data" data-i18n-ignore="true">
                          {row.postalCode ?? "—"}
                        </td>
                      </>
                    ) : null}
                    <td className="px-3 py-2">
                      <span
                        className={`inline-flex border px-2 py-0.5 text-xs font-semibold ${TONE_CLASS[importRowTone(row.status)]}`}
                      >
                        {t(importRowStatusKey(row.status))}
                      </span>
                    </td>
                    <td className="px-3 py-2 text-zinc-700">
                      {t(importRowResultKey(row.resultCode))}
                      <span className="ml-2 text-xs text-zinc-500" data-i18n-ignore="true">
                        {row.resultCode}
                      </span>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      ) : null}
    </section>
  );
}
