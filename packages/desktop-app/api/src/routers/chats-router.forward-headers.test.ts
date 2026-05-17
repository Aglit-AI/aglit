import type { Request } from 'express';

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

import { buildProviderStreamForwardHeaders } from './chats-router';

describe('buildProviderStreamForwardHeaders', () => {
  it('preserves request-scoped public model proxy auth for background remote sends', () => {
    const req = {
      headers: {
        authorization: 'Bearer oauth-token',
        'x-aglit-user-token': 'user-token',
        'x-aglit-model-proxy-token': 'model-proxy-token',
        'x-aglit-user-email': 'allen@aglit.ai',
        'x-aglit-public-chat-session': 'session-123',
        'x-aglit-session-owner': 'owner-token',
        'x-aglit-client-instance': 'client-1',
        'x-aglit-device-label': 'Demo Mac',
      },
    } as unknown as Request;

    expect(buildProviderStreamForwardHeaders(req)).toMatchObject({
      'Content-Type': 'application/json',
      Accept: 'text/event-stream',
      Authorization: 'Bearer oauth-token',
      'x-aglit-user-token': 'user-token',
      'x-aglit-model-proxy-token': 'model-proxy-token',
      'x-aglit-user-email': 'allen@aglit.ai',
      'x-aglit-public-chat-session': 'session-123',
      'x-aglit-session-owner': 'owner-token',
      'x-aglit-client-instance': 'client-1',
      'x-aglit-device-label': 'Demo Mac',
    });
  });
});
