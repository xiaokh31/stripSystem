import { Injectable, InternalServerErrorException } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import type { WarehouseListSourceRow } from './fulfillment-center-import-classifier';
import { FC_ERROR_CODES } from './fulfillment-center-rules';

const execFileAsync = promisify(execFile);
const WORKER_TIMEOUT_MS = 60_000;
const WORKER_MAX_BUFFER_BYTES = 4 * 1024 * 1024;

export type WarehouseListReadResult =
  | { status: 'OK'; rows: WarehouseListSourceRow[] }
  | { status: 'ERROR'; code: string };

const KNOWN_WORKER_ERRORS = new Set<string>([
  FC_ERROR_CODES.importFileInvalid,
  FC_ERROR_CODES.importMacroRejected,
  FC_ERROR_CODES.importSheetInvalid,
  FC_ERROR_CODES.importTooManyRows,
]);

/** Runs `unloading-worker fc-warehouse-list-read` on a stored workbook. */
@Injectable()
export class FulfillmentCenterWorkerService {
  private readonly workerPythonDir: string;

  constructor(configService: ConfigService) {
    this.workerPythonDir = configService.getOrThrow<string>(
      'app.workerPythonDir',
    );
  }

  async readWarehouseList(filePath: string): Promise<WarehouseListReadResult> {
    let stdout: string;
    try {
      ({ stdout } = await execFileAsync(
        'uv',
        [
          'run',
          'unloading-worker',
          'fc-warehouse-list-read',
          '--file',
          filePath,
        ],
        {
          cwd: this.workerPythonDir,
          encoding: 'utf8',
          timeout: WORKER_TIMEOUT_MS,
          maxBuffer: WORKER_MAX_BUFFER_BYTES,
        },
      ));
    } catch (error) {
      const parsed = this.parse(hasStdout(error) ? error.stdout : '');
      if (parsed?.status === 'ERROR') {
        return parsed;
      }
      throw this.workerFailed();
    }
    const parsed = this.parse(stdout);
    if (!parsed) {
      throw this.workerFailed();
    }
    return parsed;
  }

  private parse(stdout: string): WarehouseListReadResult | null {
    try {
      const value = JSON.parse(stdout.trim()) as {
        status?: unknown;
        code?: unknown;
        rows?: unknown;
      };
      if (
        value.status === 'ERROR' &&
        typeof value.code === 'string' &&
        KNOWN_WORKER_ERRORS.has(value.code)
      ) {
        return { status: 'ERROR', code: value.code };
      }
      if (value.status === 'OK' && Array.isArray(value.rows)) {
        const rows = value.rows.filter(
          (row): row is WarehouseListSourceRow =>
            row !== null &&
            typeof row === 'object' &&
            typeof (row as WarehouseListSourceRow).rowNo === 'number' &&
            typeof (row as WarehouseListSourceRow).code === 'string' &&
            typeof (row as WarehouseListSourceRow).address === 'string',
        );
        return rows.length === value.rows.length
          ? { status: 'OK', rows }
          : null;
      }
    } catch {
      return null;
    }
    return null;
  }

  private workerFailed(): InternalServerErrorException {
    // Never echo worker stdout: it can contain workbook cell values.
    return new InternalServerErrorException({
      code: FC_ERROR_CODES.workerFailed,
      message: 'The Warehouse List workbook could not be read by the worker.',
      details: {},
    });
  }
}

function hasStdout(error: unknown): error is { stdout: string } {
  return (
    error !== null &&
    typeof error === 'object' &&
    'stdout' in error &&
    typeof error.stdout === 'string'
  );
}
