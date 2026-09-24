import { PassThrough } from 'stream';
import { protectConsoleOutput } from '../shared/console-output';

function output(error?: NodeJS.ErrnoException) {
  const write = jest.fn(() => {
    if (error) throw error;
  });
  return { log: write, info: write, warn: write, error: write, debug: write, trace: write };
}

it.each(['EIO', 'EPIPE', 'ERR_STREAM_DESTROYED'])(
  'keeps supervisor log forwarding alive after a terminal %s',
  code => {
    const error = Object.assign(new Error(`write ${code}`), { code, syscall: 'write' });
    const target = output(error);
    const stream = new PassThrough();
    const cleanup = protectConsoleOutput(target, [stream]);
    try {
      expect(() => target.warn('generation output')).not.toThrow();
      expect(() => stream.emit('error', error)).not.toThrow();
      expect(() => target.log('next generation output')).not.toThrow();
    } finally {
      cleanup();
    }
    expect(stream.listenerCount('error')).toBe(0);
  }
);

it.each([
  { code: 'EIO', syscall: 'read' },
  { code: 'ENOSPC', syscall: 'write' },
  { code: 'EACCES', syscall: 'write' },
])('does not hide unrelated I/O failures: $code/$syscall', failure => {
  const error = Object.assign(new Error('real failure'), failure);
  const target = output(error);
  const stream = new PassThrough();
  const cleanup = protectConsoleOutput(target, [stream]);
  try {
    expect(() => target.warn('failure')).toThrow(error);
    expect(() => stream.emit('error', error)).toThrow(error);
  } finally {
    cleanup();
  }
});

it('preserves healthy output and restores the original methods', () => {
  const target = output();
  const original = target.log;
  const cleanup = protectConsoleOutput(target, []);
  target.log('healthy', 42);
  expect(original).toHaveBeenCalledWith('healthy', 42);
  cleanup();
  expect(target.log).toBe(original);
});
