import { parseRenderOutput } from './pod-renderer.service';

const sha = 'a'.repeat(64);

describe('parseRenderOutput', () => {
  it('accepts the worker OK contract', () => {
    expect(
      parseRenderOutput(
        JSON.stringify({
          layoutVersion: 'pod-delivery-order-v1',
          pageCount: 2,
          pdf: { path: '/x.pdf', sha256: sha, sizeBytes: 10 },
          status: 'OK',
          xlsx: { path: '/x.xlsx', sha256: sha, sizeBytes: 20 },
        }),
      ),
    ).toEqual({
      status: 'OK',
      layoutVersion: 'pod-delivery-order-v1',
      pageCount: 2,
      pdf: { sha256: sha, sizeBytes: 10 },
      xlsx: { sha256: sha, sizeBytes: 20 },
    });
  });

  it('returns only stable POD_RENDER_* error codes', () => {
    expect(
      parseRenderOutput(
        JSON.stringify({
          code: 'POD_RENDER_PAYLOAD_INVALID',
          field: 'isaId',
          status: 'ERROR',
        }),
      ),
    ).toEqual({ status: 'ERROR', code: 'POD_RENDER_PAYLOAD_INVALID' });
    expect(
      parseRenderOutput(JSON.stringify({ code: 'free text', status: 'ERROR' })),
    ).toBeNull();
  });

  it('rejects unrecognized or incomplete output', () => {
    expect(parseRenderOutput('Traceback ...')).toBeNull();
    expect(parseRenderOutput(JSON.stringify({ status: 'OK' }))).toBeNull();
    expect(
      parseRenderOutput(
        JSON.stringify({
          layoutVersion: 'v',
          pageCount: 1,
          pdf: { sha256: 'bad', sizeBytes: 1 },
          status: 'OK',
          xlsx: { sha256: sha, sizeBytes: 1 },
        }),
      ),
    ).toBeNull();
  });
});
