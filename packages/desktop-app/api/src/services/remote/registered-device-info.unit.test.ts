import * as fs from 'fs';
import { ReadableStream } from 'node:stream/web';
import { MessageChannel, MessagePort } from 'node:worker_threads';

(globalThis as any).ReadableStream ??= ReadableStream;
(globalThis as any).MessagePort ??= MessagePort;
(globalThis as any).MessageChannel ??= MessageChannel;

jest.mock('child_process', () => {
  const actual = jest.requireActual('child_process');
  const execFile = jest.fn();
  Object.assign(execFile, { [require('util').promisify.custom]: jest.fn() });
  return { ...actual, execFile };
});

const runCommand = require('child_process').execFile[require('util').promisify.custom] as jest.Mock;
const { getDetailedDeviceInfo } = require('./remote-access-service');

test('concurrent registrations share a hardware probe without blocking timers, then reuse its result', async () => {
  const platform = Object.getOwnPropertyDescriptor(process, 'platform')!;
  Object.defineProperty(process, 'platform', { value: 'darwin' });
  const stat = jest
    .spyOn(fs.promises, 'statfs')
    .mockResolvedValue({ blocks: 100, bsize: 4096 } as any);
  let releaseHardware!: (result: { stdout: string }) => void;
  const pending = new Promise<{ stdout: string }>(resolve => {
    releaseHardware = resolve;
  });
  runCommand.mockImplementation((file: string) => {
    if (file.endsWith('system_profiler')) return pending;
    return Promise.resolve({
      stdout: file.endsWith('sysctl') ? 'Mac14,2' : "Now drawing from 'AC Power'",
    });
  });
  try {
    const first = getDetailedDeviceInfo('Agle');
    const second = getDetailedDeviceInfo('Agle');
    await new Promise(resolve => setTimeout(resolve, 0));
    const hardwareCalls = () =>
      runCommand.mock.calls.filter(([file]) => file.endsWith('system_profiler'));
    expect(hardwareCalls()).toHaveLength(1);
    expect(hardwareCalls()[0][2]).toMatchObject({ timeout: 3000, killSignal: 'SIGKILL' });
    releaseHardware({
      stdout: 'Model Name: MacBook Air\nModel Identifier: Mac14,2\nChip: Apple M2',
    });
    const results = await Promise.all([first, second]);
    expect(results[0].specs.cpuModel).toBe('Apple M2');
    expect(results[1].specs).toEqual(results[0].specs);
    await getDetailedDeviceInfo('Renamed Agle');
    expect(hardwareCalls()).toHaveLength(1);
  } finally {
    stat.mockRestore();
    Object.defineProperty(process, 'platform', platform);
  }
});
