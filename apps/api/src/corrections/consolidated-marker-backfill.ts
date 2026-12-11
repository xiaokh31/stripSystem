import type { PrismaClient } from '../generated/prisma/client';

/**
 * FILE-UPLOAD-03 rule 8: historical containers whose system number still ends in
 * the consolidated marker `B` (for example one imported before the rule).
 *
 * The container number is never renamed: it is printed on pallet QR codes,
 * labels, loading and wage records. Renaming needs a separate office decision.
 * This command only lists them (dry-run, the default) and, with `apply`, sets the
 * consolidated flag on the ones not yet marked. It is idempotent.
 */
export const CONSOLIDATED_MARKER_BACKFILL_VERSION =
  'consolidated-marker-backfill-v1';
export const LEGACY_CONSOLIDATED_SOURCE = 'legacy_container_no';

/** Eleven-character container number followed by the `B` marker. */
const LEGACY_CONSOLIDATED_NUMBER = /^[A-Z]{4}\d{7}B$/u;

export interface ConsolidatedMarkerBackfillReport {
  contractVersion: typeof CONSOLIDATED_MARKER_BACKFILL_VERSION;
  mode: 'dry-run' | 'apply';
  containersWithMarker: number;
  alreadyMarked: number;
  pending: number;
  written: number;
  /** Container numbers only; no other business values. */
  containerNos: string[];
}

type BackfillPrisma = Pick<PrismaClient, 'container' | '$transaction'>;

export async function runConsolidatedMarkerBackfill(
  prisma: BackfillPrisma,
  options: {
    apply: boolean;
    /** Tests only: restrict to these container ids on a shared database. */
    containerIds?: string[];
  },
): Promise<ConsolidatedMarkerBackfillReport> {
  const candidates = await prisma.container.findMany({
    where: {
      containerNo: { endsWith: 'B' },
      ...(options.containerIds ? { id: { in: options.containerIds } } : {}),
    },
    select: { id: true, containerNo: true, isConsolidated: true },
    orderBy: { containerNo: 'asc' },
  });
  const marked = candidates.filter((container) =>
    LEGACY_CONSOLIDATED_NUMBER.test(container.containerNo),
  );
  const pending = marked.filter((container) => !container.isConsolidated);
  let written = 0;
  if (options.apply && pending.length > 0) {
    const result = await prisma.$transaction(async (tx) =>
      tx.container.updateMany({
        where: {
          id: { in: pending.map((container) => container.id) },
          isConsolidated: false,
        },
        data: {
          isConsolidated: true,
          consolidatedSource: LEGACY_CONSOLIDATED_SOURCE,
        },
      }),
    );
    written = result.count;
  }
  return {
    contractVersion: CONSOLIDATED_MARKER_BACKFILL_VERSION,
    mode: options.apply ? 'apply' : 'dry-run',
    containersWithMarker: marked.length,
    alreadyMarked: marked.length - pending.length,
    pending: options.apply ? pending.length - written : pending.length,
    written,
    containerNos: marked.map((container) => container.containerNo),
  };
}
