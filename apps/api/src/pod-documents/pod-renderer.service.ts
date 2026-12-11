import { Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';

const execFileAsync = promisify(execFile);
const WORKER_TIMEOUT_MS = 180_000;
const WORKER_MAX_BUFFER_BYTES = 1024 * 1024;
const RENDER_CODE_PATTERN = /^POD_RENDER_[A-Z_]+$/;

export interface PodRenderedFile {
  sha256: string;
  sizeBytes: number;
}

export type PodRenderResult =
  | {
      status: 'OK';
      pdf: PodRenderedFile;
      xlsx: PodRenderedFile;
      pageCount: number;
      layoutVersion: string;
    }
  | { status: 'ERROR'; code: string };

/**
 * Runs `unloading-worker pod-render` (AMZ-POD-02). The worker writes the PDF
 * and the Excel atomically from one payload; a stable `POD_RENDER_*` code is
 * returned on a render failure. Any other failure throws.
 */
@Injectable()
export class PodRendererService {
  private readonly workerPythonDir: string;

  constructor(configService: ConfigService) {
    this.workerPythonDir = configService.getOrThrow<string>(
      'app.workerPythonDir',
    );
  }

  async render(
    payloadPath: string,
    pdfPath: string,
    xlsxPath: string,
  ): Promise<PodRenderResult> {
    let stdout: string;
    try {
      ({ stdout } = await execFileAsync(
        'uv',
        [
          'run',
          'unloading-worker',
          'pod-render',
          '--input',
          payloadPath,
          '--pdf',
          pdfPath,
          '--xlsx',
          xlsxPath,
        ],
        {
          cwd: this.workerPythonDir,
          encoding: 'utf8',
          timeout: WORKER_TIMEOUT_MS,
          maxBuffer: WORKER_MAX_BUFFER_BYTES,
        },
      ));
    } catch (error) {
      const parsed = parseRenderOutput(hasStdout(error) ? error.stdout : '');
      if (parsed?.status === 'ERROR') {
        return parsed;
      }
      throw new Error('POD renderer process failed.');
    }
    const parsed = parseRenderOutput(stdout);
    if (!parsed) {
      throw new Error('POD renderer output was not recognized.');
    }
    return parsed;
  }
}

/** Never echoes worker output: only the recognized structure is returned. */
export function parseRenderOutput(stdout: string): PodRenderResult | null {
  let value: Record<string, unknown>;
  try {
    value = JSON.parse(stdout.trim()) as Record<string, unknown>;
  } catch {
    return null;
  }
  if (
    value.status === 'ERROR' &&
    typeof value.code === 'string' &&
    RENDER_CODE_PATTERN.test(value.code)
  ) {
    return { status: 'ERROR', code: value.code };
  }
  if (value.status !== 'OK') {
    return null;
  }
  const pdf = renderedFile(value.pdf);
  const xlsx = renderedFile(value.xlsx);
  if (
    !pdf ||
    !xlsx ||
    typeof value.pageCount !== 'number' ||
    typeof value.layoutVersion !== 'string'
  ) {
    return null;
  }
  return {
    status: 'OK',
    pdf,
    xlsx,
    pageCount: value.pageCount,
    layoutVersion: value.layoutVersion,
  };
}

function renderedFile(value: unknown): PodRenderedFile | null {
  if (value === null || typeof value !== 'object') {
    return null;
  }
  const file = value as Record<string, unknown>;
  return typeof file.sha256 === 'string' &&
    /^[0-9a-f]{64}$/.test(file.sha256) &&
    typeof file.sizeBytes === 'number' &&
    Number.isInteger(file.sizeBytes) &&
    file.sizeBytes > 0
    ? { sha256: file.sha256, sizeBytes: file.sizeBytes }
    : null;
}

function hasStdout(error: unknown): error is { stdout: string } {
  return (
    error !== null &&
    typeof error === 'object' &&
    'stdout' in error &&
    typeof error.stdout === 'string'
  );
}
