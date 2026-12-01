import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import {
  appendSessionTimelineEntry,
  countSessionTimelineToolExecutions,
  getSessionTimelineDir,
  readSessionExecutionEntries,
  scanSessionTimelineMessages,
} from './session-timeline-log';

const session = () => fs.mkdtempSync(path.join(os.tmpdir(), 'timeline-incremental-'));
const tool = (id: string, content = 'ok') => ({ role: 'tool', tool_use_id: id, content, timestamp: new Date().toISOString() });
const chunkFiles = (dir: string) => fs.readdirSync(getSessionTimelineDir(dir)).filter(name => name !== 'manifest.json')
  .map(name => path.join(getSessionTimelineDir(dir), name));

test('tool counts and lookups follow appends without rereading old bytes', async () => {
  const dir = session();
  appendSessionTimelineEntry(dir, tool('a'));
  appendSessionTimelineEntry(dir, tool('b'));
  assert.equal(await countSessionTimelineToolExecutions(dir), 2);

  const reads: number[] = [];
  const original = fs.promises.open;
  (fs.promises as any).open = async (...args: Parameters<typeof original>) => {
    const handle = await original(...args);
    const read = handle.read.bind(handle);
    (handle as any).read = (buffer: Buffer, offset: number, length: number, position: number) => {
      reads.push(length);
      return read(buffer, offset, length, position);
    };
    return handle;
  };
  try {
    const before = fs.statSync(chunkFiles(dir)[0]!).size;
    appendSessionTimelineEntry(dir, tool('c', 'third'));
    const appended = fs.statSync(chunkFiles(dir)[0]!).size - before;
    reads.length = 0;
    assert.equal(await countSessionTimelineToolExecutions(dir), 3);
    // Head check, boundary byte, then only the appended line.
    assert.ok(reads.every(length => length <= Math.max(256, appended)), `reads ${reads}`);
    assert.ok(reads.includes(appended));
  } finally {
    (fs.promises as any).open = original;
  }

  const hits = await readSessionExecutionEntries(dir, 'c');
  assert.equal(hits.length, 1);
  assert.equal(hits[0]!.content, 'third');
  assert.deepEqual(await readSessionExecutionEntries(dir, 'missing'), []);
});

test('a recreated chunk is rescanned instead of extended', async () => {
  const dir = session();
  appendSessionTimelineEntry(dir, tool('old-1'));
  appendSessionTimelineEntry(dir, tool('old-2'));
  assert.equal(await countSessionTimelineToolExecutions(dir), 2);
  const [chunk] = chunkFiles(dir);
  const lines = fs.readFileSync(chunk!, 'utf8').split('\n').filter(Boolean);
  const replacement = lines.map(line => line.replace('old-', 'new-')).join('\n') + '\n' +
    lines[1]!.replace('old-2', 'new-3') + '\n';
  fs.rmSync(chunk!);
  fs.writeFileSync(chunk!, replacement);
  const ids = new Set<string>();
  await readSessionExecutionEntries(dir, null, ids);
  assert.deepEqual([...ids].sort(), ['new-1', 'new-2', 'new-3']);
});

test('message scan caches selections per key and picks up new lines', async () => {
  const dir = session();
  const user = (text: string) => ({ role: 'user', content: text, timestamp: new Date().toISOString() });
  appendSessionTimelineEntry(dir, user('one'));
  appendSessionTimelineEntry(dir, tool('t'));
  let calls = 0;
  const select = (entry: any) => { calls += 1; return entry.content as string; };
  assert.deepEqual(await scanSessionTimelineMessages(dir, 'k', select), ['one']);
  assert.deepEqual(await scanSessionTimelineMessages(dir, 'k', select), ['one']);
  assert.equal(calls, 1);
  appendSessionTimelineEntry(dir, user('two'));
  assert.deepEqual(await scanSessionTimelineMessages(dir, 'k', select), ['one', 'two']);
  assert.equal(calls, 2);
  const [a, b] = await Promise.all([scanSessionTimelineMessages(dir, 'k2', select), scanSessionTimelineMessages(dir, 'k2', select)]);
  assert.deepEqual(a, ['one', 'two']);
  assert.deepEqual(b, ['one', 'two']);
});
