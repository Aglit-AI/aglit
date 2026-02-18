/// <reference types="jest" />
/** @jest-environment node */

import { ReadableStream } from 'node:stream/web';
import { MessageChannel, MessagePort } from 'node:worker_threads';

if (!(globalThis as any).ReadableStream) {
  (globalThis as any).ReadableStream = ReadableStream;
}
if (!(globalThis as any).MessagePort) {
  (globalThis as any).MessagePort = MessagePort;
}
if (!(globalThis as any).MessageChannel) {
  (globalThis as any).MessageChannel = MessageChannel;
}

import { buildApprovalRequest } from './agent-management-service';

describe('buildApprovalRequest', () => {
  it('prefers the provided approval request over tool reason', () => {
    const result = buildApprovalRequest({
      provided: 'Can I search Google to see what people are saying about OpenClaw?',
      toolReason: 'Searching Google for OpenClaw opinions',
      displayName: 'Google',
    });

    expect(result).toBe('Can I search Google to see what people are saying about OpenClaw?');
  });

  it('falls back to tool reason when provided approval request is missing', () => {
    const result = buildApprovalRequest({
      provided: '   ',
      toolReason: 'Searching Google for OpenClaw opinions',
      displayName: 'Google',
    });

    expect(result).toBe('Searching Google for OpenClaw opinions.');
  });
});
