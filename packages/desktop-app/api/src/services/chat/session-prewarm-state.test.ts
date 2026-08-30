/// <reference types="jest" />
/** @jest-environment node */

import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { ReadableStream, TransformStream } from 'node:stream/web';
import { MessageChannel, MessagePort } from 'node:worker_threads';

(globalThis as typeof globalThis & { ReadableStream?: typeof ReadableStream }).ReadableStream ??=
  ReadableStream;
(globalThis as typeof globalThis & { TransformStream?: typeof TransformStream }).TransformStream ??=
  TransformStream;
(globalThis as typeof globalThis & { MessageChannel?: typeof MessageChannel }).MessageChannel ??=
  MessageChannel;
(globalThis as typeof globalThis & { MessagePort?: typeof MessagePort }).MessagePort ??=
  MessagePort;

describe('updateSessionPrewarmState', () => {
  it('keeps identical reconciliation writes byte-for-byte inert', async () => {
    const sessionPath = fs.mkdtempSync(path.join(os.tmpdir(), 'aglit-prewarm-state-'));
    const configPath = path.join(sessionPath, 'session-config.json');
    const initialConfig = {
      createdAt: '2026-08-29T12:00:00.000Z',
      updatedAt: '2026-08-29T12:00:00.000Z',
      hiddenUntilUserMessage: false,
      awaitingUserMessage: false,
      context: null,
      prewarmExamplePhrases: ['One', 'Two'],
    };
    fs.writeFileSync(configPath, JSON.stringify(initialConfig, null, 2), 'utf8');
    const before = fs.readFileSync(configPath, 'utf8');

    const { updateSessionPrewarmState } = await import('./chat-history-service');
    await updateSessionPrewarmState(sessionPath, {
      hiddenUntilUserMessage: false,
      awaitingUserMessage: false,
      context: null,
      prewarmExamplePhrases: ['One', 'Two'],
    });

    expect(fs.readFileSync(configPath, 'utf8')).toBe(before);
    fs.rmSync(sessionPath, { recursive: true, force: true });
  });
});
