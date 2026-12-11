import { AsyncJobsProcessor } from './async-jobs.processor';
import { AsyncJobType } from '../generated/prisma/enums';
import type { AsyncJobPayload } from './async-jobs.types';

describe('AsyncJobsProcessor POD generation', () => {
  const actor = {
    id: 'u-1',
    email: null,
    name: 'Office',
    roles: ['OFFICE'],
    permissions: [],
  };
  const payload: AsyncJobPayload = {
    asyncJobId: 'job-1',
    jobType: AsyncJobType.POD_DOCUMENT_GENERATION,
    targetType: 'POD_REVISION',
    targetId: 'rev-1',
    actor,
  };

  function processorWith(runGeneration: jest.Mock): AsyncJobsProcessor {
    const unused = {} as never;
    return new AsyncJobsProcessor(
      unused,
      unused,
      unused,
      unused,
      unused,
      unused,
      { runGeneration } as never,
    );
  }

  it('renders the revision and reports success', async () => {
    const runGeneration = jest.fn().mockResolvedValue({
      id: 'rev-1',
      generationStatus: 'GENERATED',
      generationErrorCode: null,
    });
    const processor = processorWith(runGeneration);
    await expect((processor as any).runBusinessJob(payload)).resolves.toEqual({
      revisionId: 'rev-1',
      generationStatus: 'GENERATED',
    });
    expect(runGeneration).toHaveBeenCalledWith('rev-1', actor);
  });

  it('fails the job with the stable code the revision recorded', async () => {
    const runGeneration = jest.fn().mockResolvedValue({
      id: 'rev-1',
      generationStatus: 'FAILED',
      generationErrorCode: 'POD_RENDER_TEXT_OVERFLOW',
    });
    await expect(
      (processorWith(runGeneration) as any).runBusinessJob(payload),
    ).rejects.toThrow('POD_RENDER_TEXT_OVERFLOW');
  });
});
