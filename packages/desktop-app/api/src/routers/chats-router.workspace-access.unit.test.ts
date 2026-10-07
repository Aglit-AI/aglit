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

import { resolveTeamChatHistoryUserEmailFilter } from './chats-router';

describe('resolveTeamChatHistoryUserEmailFilter', () => {
  it.each(['creator@example.com', 'authorized-member@example.com'])(
    'omits creator filtering for authorized team history requested by %s',
    remoteAuthUserEmail => {
      expect(
        resolveTeamChatHistoryUserEmailFilter({
          authorizedTeamScope: true,
          remoteAuthUserEmail,
        })
      ).toBeUndefined();
    }
  );

  it('preserves creator isolation for unscoped chat history', () => {
    expect(
      resolveTeamChatHistoryUserEmailFilter({
        remoteAuthUserEmail: ' Creator@Example.com ',
      })
    ).toBe('creator@example.com');
  });

  it('keeps creator filtering without authorized team scope', () => {
    expect(
      resolveTeamChatHistoryUserEmailFilter({
        authorizedTeamScope: false,
        remoteAuthUserEmail: ' Creator@Example.com ',
      })
    ).toBe('creator@example.com');
  });
});
