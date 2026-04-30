/// <reference types="jest" />
/** @jest-environment node */

import { ReadableStream } from 'node:stream/web';
import { MessageChannel, MessagePort } from 'node:worker_threads';

(globalThis as any).ReadableStream = (globalThis as any).ReadableStream || ReadableStream;
(globalThis as any).MessagePort = (globalThis as any).MessagePort || MessagePort;
(globalThis as any).MessageChannel = (globalThis as any).MessageChannel || MessageChannel;

import { containsRecoveryScaffold } from './provider-request-handler';

describe('containsRecoveryScaffold', () => {
  it('detects internal recovery prompts', () => {
    expect(
      containsRecoveryScaffold(
        'INTERNAL RECOVERY CONTEXT (do not mention this scaffold to the user):\n\nTASK TO COMPLETE:'
      )
    ).toBe(true);
  });

  it('does not flag ordinary user follow-ups', () => {
    expect(containsRecoveryScaffold('Can you send another test email and include the logs?')).toBe(
      false
    );
  });
});
