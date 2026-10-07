/** @jest-environment node */
import fs from 'fs';
import os from 'os';
import path from 'path';
import { nativeUserHistory } from './codex-native-user-history';

describe('native rollout recovery boundaries', () => {
  let root: string;
  let file: string;
  const thread = 'original-thread';
  const user = (id: string, text = '全文🙂'.repeat(20000)) =>
    JSON.stringify({
      type: 'event_msg',
      payload: {
        type: 'item_completed',
        thread_id: thread,
        item: { type: 'UserMessage', client_id: id, content: [{ type: 'text', text }] },
      },
    }) + '\n';
  beforeEach(() => {
    root = fs.mkdtempSync(path.join(os.tmpdir(), 'native-history-reader-'));
    file = path.join(root, 'rollout.jsonl');
    fs.writeFileSync(
      file,
      JSON.stringify({ type: 'session_meta', payload: { id: thread } }) + '\n'
    );
  });
  afterEach(() => fs.rmSync(root, { recursive: true, force: true }));

  it('recovers full multibyte input across chunks and pages after its saved boundary', async () => {
    fs.appendFileSync(file, user('old'));
    const boundary = await nativeUserHistory.capture(thread, file);
    fs.appendFileSync(
      file,
      JSON.stringify({
        type: 'response_item',
        payload: { type: 'function_call_output', output: 'Tool output'.repeat(20000) },
      }) + '\n'
    );
    fs.appendFileSync(
      file,
      Array.from({ length: 101 }, (_, index) =>
        user('new-' + index, index === 100 ? undefined : 'Input')
      ).join('')
    );
    const first = await nativeUserHistory.read(
      thread,
      file,
      boundary.cursor!,
      boundary,
      () => false
    );
    expect(first.data).toHaveLength(100);
    expect(first.nextCursor).not.toBeNull();
    const second = await nativeUserHistory.read(
      thread,
      file,
      first.nextCursor!,
      boundary,
      () => false
    );
    expect(second.data).toEqual([
      {
        item: {
          type: 'userMessage',
          clientId: 'new-100',
          content: [{ type: 'text', text: '全文🙂'.repeat(20000) }],
        },
      },
    ]);
    expect(second.nextCursor).toBeNull();
  });

  it('retains a partially written record in the before-send window and refuses to prove absence', async () => {
    const record = user('pending');
    fs.appendFileSync(file, record.slice(0, 20));
    const boundary = await nativeUserHistory.capture(thread, file);
    await expect(
      nativeUserHistory.read(thread, file, boundary.cursor!, boundary, () => false)
    ).rejects.toThrow('incomplete');
    fs.appendFileSync(file, record.slice(20));
    const result = await nativeUserHistory.read(
      thread,
      file,
      boundary.cursor!,
      boundary,
      () => false
    );
    expect((result.data[0].item as any).clientId).toBe('pending');
  });

  it('fails closed when a saved rollout was replaced', async () => {
    const boundary = await nativeUserHistory.capture(thread, file);
    fs.renameSync(file, file + '.old');
    fs.writeFileSync(file, fs.readFileSync(file + '.old'));
    await expect(
      nativeUserHistory.read(thread, file, boundary.cursor!, boundary, () => false)
    ).rejects.toThrow('replaced');
  });

  it('rejects a different thread even when the path remains the same', async () => {
    const boundary = await nativeUserHistory.capture(thread, file);
    fs.writeFileSync(
      file,
      JSON.stringify({ type: 'session_meta', payload: { id: 'another-thread' } }) + '\n'
    );
    await expect(
      nativeUserHistory.read(thread, file, boundary.cursor!, boundary, () => false)
    ).rejects.toThrow('identity');
  });

  it('honors cancellation before reading pending user records', async () => {
    fs.appendFileSync(file, user('pending'));
    await expect(
      nativeUserHistory.read(thread, file, undefined, undefined, () => true)
    ).rejects.toThrow('closed');
  });
});
