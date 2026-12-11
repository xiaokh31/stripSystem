import { PrismaPg } from '@prisma/adapter-pg';
import { PrismaClient } from '../generated/prisma/client';
import { runConsolidatedMarkerBackfill } from './consolidated-marker-backfill';

/**
 * FILE-UPLOAD-03 CLI: `node dist/src/corrections/backfill-consolidated-marker.js [--apply]`.
 * Dry-run by default (read only). Prints one JSON report with container numbers
 * and counts only. See docs/runbooks/consolidated-container-marker.md.
 */

const apply = process.argv.includes('--apply');
const databaseUrl = process.env.DATABASE_URL;
if (!databaseUrl) throw new Error('DATABASE_URL_REQUIRED');

const prisma = new PrismaClient({ adapter: new PrismaPg(databaseUrl) });

async function main(): Promise<void> {
  try {
    const report = await runConsolidatedMarkerBackfill(prisma, { apply });
    process.stdout.write(`${JSON.stringify(report, null, 2)}\n`);
  } finally {
    await prisma.$disconnect();
  }
}

void main().catch((error: unknown) => {
  process.stderr.write(
    `${JSON.stringify({
      code:
        error instanceof Error && /^[A-Z0-9_]+$/u.test(error.message)
          ? error.message
          : 'CONSOLIDATED_MARKER_BACKFILL_FAILED',
    })}\n`,
  );
  process.exitCode = 1;
});
