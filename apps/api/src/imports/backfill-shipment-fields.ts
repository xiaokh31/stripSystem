import { ConfigService } from '@nestjs/config';
import { PrismaPg } from '@prisma/adapter-pg';
import { appConfig } from '../config/app.config';
import { PrismaClient } from '../generated/prisma/client';
import { ParserProfileWorkerService } from '../parser-learning-cases/parser-profile-worker.service';
import {
  runShipmentFieldsBackfill,
  workerBackfillParsers,
} from './shipment-fields-backfill';
import { WorkerParserService } from './worker-parser.service';

/**
 * AMZ-POD-03 CLI: `node dist/src/imports/backfill-shipment-fields.js [--apply]`.
 * Dry-run by default. Prints one JSON count report (ids, codes and counts
 * only) to stdout. See docs/runbooks/shipment-fields-backfill.md.
 */

const apply = process.argv.includes('--apply');
const databaseUrl = process.env.DATABASE_URL;
if (!databaseUrl) throw new Error('DATABASE_URL_REQUIRED');

const config = new ConfigService(appConfig());
const prisma = new PrismaClient({ adapter: new PrismaPg(databaseUrl) });
const builtInWorker = new WorkerParserService(config);
const profileWorker = new ParserProfileWorkerService(config);

async function main(): Promise<void> {
  try {
    const report = await runShipmentFieldsBackfill(
      {
        prisma,
        storageRoot: config.getOrThrow<string>('app.storageRoot'),
        ...workerBackfillParsers(builtInWorker, profileWorker),
      },
      { apply },
    );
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
          : 'SHIPMENT_FIELDS_BACKFILL_FAILED',
    })}\n`,
  );
  process.exitCode = 1;
});
