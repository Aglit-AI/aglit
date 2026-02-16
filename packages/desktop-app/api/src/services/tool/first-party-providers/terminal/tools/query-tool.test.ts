const { ReadableStream } = require('node:stream/web');
const { MessageChannel, MessagePort } = require('node:worker_threads');

if (!(global as any).ReadableStream) {
  (global as any).ReadableStream = ReadableStream;
}
if (!(global as any).MessagePort) {
  (global as any).MessagePort = MessagePort;
}
if (!(global as any).MessageChannel) {
  (global as any).MessageChannel = MessageChannel;
}

import { validateReadOnlyCommand } from './query-tool';

describe('validateReadOnlyCommand', () => {
  it('allows Windows dir listing commands', () => {
    const result = validateReadOnlyCommand('dir /s /b *deploy*');
    expect(result.valid).toBe(true);
  });

  it('allows Windows findstr search commands', () => {
    const result = validateReadOnlyCommand('findstr /i deploy *.log');
    expect(result.valid).toBe(true);
  });

  it('allows where as read-only file info command', () => {
    const result = validateReadOnlyCommand('where git');
    expect(result.valid).toBe(true);
  });

  it('rejects dangerous command chaining', () => {
    const result = validateReadOnlyCommand('dir && del /q deploy.log');
    expect(result.valid).toBe(false);
  });
});
