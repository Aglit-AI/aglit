import 'reflect-metadata';

const workerThreads = require('node:worker_threads') as {
  MessageChannel: typeof globalThis.MessageChannel;
  MessagePort: typeof globalThis.MessagePort;
};

if (typeof globalThis.MessageChannel === 'undefined') {
  (globalThis as any).MessageChannel = workerThreads.MessageChannel;
}
if (typeof globalThis.MessagePort === 'undefined') {
  (globalThis as any).MessagePort = workerThreads.MessagePort;
}

const streamWeb = require('node:stream/web') as {
  ReadableStream?: typeof globalThis.ReadableStream;
  WritableStream?: typeof globalThis.WritableStream;
  TransformStream?: typeof globalThis.TransformStream;
};

if (typeof globalThis.ReadableStream === 'undefined' && streamWeb.ReadableStream) {
  (globalThis as any).ReadableStream = streamWeb.ReadableStream;
}
if (typeof globalThis.WritableStream === 'undefined' && streamWeb.WritableStream) {
  (globalThis as any).WritableStream = streamWeb.WritableStream;
}
if (typeof globalThis.TransformStream === 'undefined' && streamWeb.TransformStream) {
  (globalThis as any).TransformStream = streamWeb.TransformStream;
}

import { resolveWorkspaceChatHistoryUserEmailFilter } from './chats-router';

describe('resolveWorkspaceChatHistoryUserEmailFilter', () => {
  it.each(['creator@example.com', 'authorized-member@example.com'])(
    'omits creator filtering for workspace history requested by %s',
    remoteAuthUserEmail => {
      expect(
        resolveWorkspaceChatHistoryUserEmailFilter({
          workspaceId: 'workspace-1',
          remoteAuthUserEmail,
        })
      ).toBeUndefined();
    }
  );

  it('preserves creator isolation for unscoped chat history', () => {
    expect(
      resolveWorkspaceChatHistoryUserEmailFilter({
        remoteAuthUserEmail: ' Creator@Example.com ',
      })
    ).toBe('creator@example.com');
  });

  it.each(['', '   '])('keeps creator filtering for an empty workspace %j', workspaceId => {
    expect(
      resolveWorkspaceChatHistoryUserEmailFilter({
        workspaceId,
        remoteAuthUserEmail: ' Creator@Example.com ',
      })
    ).toBe('creator@example.com');
  });
});
