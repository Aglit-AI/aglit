import { createDesktopCaptureSourceQuery } from './desktop-capture-source-query';

test('denied capture never starts a native request', async () => {
  const native = jest.fn();
  const query = createDesktopCaptureSourceQuery(native, () => 'denied');
  await expect(query({}, 10)).rejects.toMatchObject({ name: 'NotAllowedError' });
  expect(native).not.toHaveBeenCalled();
});

test('timed-out callers reuse the still-pending native request', async () => {
  let resolve!: (value: string[]) => void;
  const native = jest.fn(
    () =>
      new Promise<string[]>(done => {
        resolve = done;
      })
  );
  const query = createDesktopCaptureSourceQuery(native, () => 'granted');
  await expect(query({ types: ['screen'] }, 1)).rejects.toThrow('still pending');
  await expect(query({ types: ['window'] }, 1)).rejects.toThrow('still pending');
  const retry = query({ types: ['screen'] }, 1000);
  resolve(['screen']);
  await expect(retry).resolves.toEqual(['screen']);
  expect(native).toHaveBeenCalledTimes(1);
});

test('a settled failure permits a later explicit retry', async () => {
  const native = jest
    .fn()
    .mockRejectedValueOnce(new Error('capture failed'))
    .mockResolvedValue(['screen']);
  const query = createDesktopCaptureSourceQuery(native, () => 'granted');
  await expect(query({}, 100)).rejects.toThrow('capture failed');
  await expect(query({}, 100)).resolves.toEqual(['screen']);
  expect(native).toHaveBeenCalledTimes(2);
});
