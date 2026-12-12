import { Fragment } from "react";
import type { Locale } from "../../lib/i18n/catalog";
import { createTranslator } from "../../lib/i18n/translator";
import {
  fbaHighlightSegments,
  fbaMatchView,
  type ContainerFbaMatchFields,
} from "./container-combobox-flow";

/**
 * WEB-OPS-10: the second line under a container number when the search
 * matched an FBA Shipment ID. Renders nothing for container-number-only
 * matches and for inventory suggestions (which carry no match fields).
 * FBA values are raw data and are never translated.
 */
export function ContainerFbaMatchDetail({
  className,
  item,
  locale,
  query,
}: {
  className?: string;
  item: ContainerFbaMatchFields;
  locale: Locale;
  query: string;
}) {
  const view = fbaMatchView(item);
  if (!view) return null;
  const { format, t } = createTranslator(locale);

  return (
    <span
      className={[
        "flex min-w-0 flex-wrap items-baseline gap-x-1.5 gap-y-0.5 font-sans text-xs font-normal text-zinc-600",
        className ?? "",
      ].join(" ")}
      data-container-fba-match="true"
    >
      <span className="shrink-0 font-medium text-zinc-500">
        {t("i18n.containers.search.fbaPrefix")}
      </span>
      {view.values.map((value, index) => (
        <Fragment key={value}>
          <span
            className="min-w-0 max-w-full break-all font-mono text-zinc-800"
            title={format("i18n.containers.search.fbaTitle", { value })}
          >
            {fbaHighlightSegments(value, query).map((segment, segmentIndex) =>
              segment.highlighted ? (
                <strong className="font-bold text-zinc-950" key={segmentIndex}>
                  {segment.text}
                </strong>
              ) : (
                <Fragment key={segmentIndex}>{segment.text}</Fragment>
              ),
            )}
            {index < view.values.length - 1 ? "," : null}
          </span>
        </Fragment>
      ))}
      {view.moreCount > 0 ? (
        <span className="shrink-0 text-zinc-500">
          {format("i18n.containers.search.moreFba", { count: view.moreCount })}
        </span>
      ) : null}
    </span>
  );
}
