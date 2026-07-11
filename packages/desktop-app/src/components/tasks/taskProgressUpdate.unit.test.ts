import { withTaskProgressReviewTimeout } from './taskProgressUpdate';

describe('task progress review timeout', () => {
  afterEach(() => jest.useRealTimers());

  it('returns a completed review before the deadline', async () => {
    await expect(withTaskProgressReviewTimeout(Promise.resolve('done'), 10)).resolves.toBe('done');
  });

  it('rejects a hung review so the persisted local snapshot can remain visible', async () => {
    jest.useFakeTimers();
    const result = withTaskProgressReviewTimeout(new Promise<string>(() => {}), 25);
    jest.advanceTimersByTime(25);
    await expect(result).rejects.toThrow('Live task review timed out');
  });
});
