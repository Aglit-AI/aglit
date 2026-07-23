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

import {
  buildApprovalRequest,
  isConciseApprovalQuestion,
  isExplicitHighRiskApprovalRequest,
} from './agent-management-service';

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

    expect(result).toBe('Searching Google for OpenClaw opinions?');
  });
});

describe('isConciseApprovalQuestion', () => {
  it('accepts only concise question-form approval requests', () => {
    expect(isConciseApprovalQuestion('Can I run this command?')).toBe(true);
    expect(isConciseApprovalQuestion('Run this command.')).toBe(false);
    expect(isConciseApprovalQuestion(`Can I ${'really '.repeat(50)}run this command?`)).toBe(false);
  });
});

describe('isExplicitHighRiskApprovalRequest', () => {
  it('forces gating only for a concise question above the high-risk threshold', () => {
    expect(isExplicitHighRiskApprovalRequest(90, 'Can I run this command?')).toBe(true);
    expect(isExplicitHighRiskApprovalRequest(75, 'Can I run this command?')).toBe(false);
    expect(isExplicitHighRiskApprovalRequest(90, '   ')).toBe(false);
    expect(isExplicitHighRiskApprovalRequest(90, 'Run this command.')).toBe(false);
    expect(isExplicitHighRiskApprovalRequest(null, 'Can I run this command?')).toBe(false);
  });
});
