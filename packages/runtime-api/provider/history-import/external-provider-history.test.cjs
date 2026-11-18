'use strict';
const assert = require('node:assert/strict');
const { test } = require('node:test');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { discoverExternalProviderHistory, geminiToClaude } = require('./external-provider-history.cjs');
const id = '12345678-1234-4234-8234-123456789abc';
const startedAt = '2026-01-01T00:00:00Z';

test('the bundled converter retains every pinned upstream byte', async () => {
  const { createHash } = require('node:crypto');
  const pin = JSON.parse(await fs.readFile(path.join(__dirname, 'session-migrate-pin.json'), 'utf8'));
  for (const [name, expected] of Object.entries(pin.files)) {
    const bytes = await fs.readFile(path.join(__dirname, 'upstream', name));
    assert.equal(createHash('sha256').update(bytes).digest('hex'), expected, name);
  }
});
const transcript = { startTime: startedAt, messages: [
  { type: 'user', content: 'Remember migration-marker' },
  { type: 'gemini', content: 'Remembered', model: 'gemini-test', toolCalls: [
    { id: 'call1', name: 'read_file', args: { path: 'example.txt' }, status: 'cancelled', result: { error: 'Cancelled by user' } }
  ] }
] };

test('Gemini retains dialogue, tool IDs, arguments and cancelled results without pending approval replay', () => {
  const records = geminiToClaude(Buffer.from(JSON.stringify(transcript)), id).toString().trim().split('\n').map(JSON.parse);
  assert.equal(records.length, 3);
  assert.equal(records[0].message.content[0].text, 'Remember migration-marker');
  assert.deepEqual(records[1].message.content[1], { type: 'tool_use', id: 'call1', name: 'read_file', input: { path: 'example.txt' } });
  assert.equal(records[2].message.content[0].tool_use_id, 'call1');
  assert.equal(records[2].message.content[0].is_error, true);
  assert.equal(records[1].parentUuid, records[0].uuid);
  assert.equal(geminiToClaude(Buffer.from(JSON.stringify(transcript)), id).toString(), records.map(JSON.stringify).join('\n') + '\n');
});

test('unsupported attachments and in-progress tool calls fail rather than losing context', () => {
  for (const messages of [
    [{ type: 'user', content: [{ text: 'example', inlineData: 'image' }] }],
    [{ type: 'gemini', content: '', toolCalls: [{ id: 'c', name: 'write_file', args: {}, status: 'executing' }] }],
    [{ type: 'gemini', content: '', toolCalls: [{ id: 'c', name: 'write_file', args: {}, status: 'success' }] }]
  ]) assert.throws(() => geminiToClaude(Buffer.from(JSON.stringify({ startTime: startedAt, messages })), id));
});

test('fixed native paths discover six providers, exclude completed keys and preserve every source byte', async t => {
  const home = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'external-history-')));
  t.after(() => fs.rm(home, { recursive: true, force: true }));
  const sources = {
    ['.claude/projects/workspace/' + id + '.jsonl']: 'claude-fixture',
    '.gemini/tmp/workspace/chats/session-test.json': JSON.stringify(transcript),
    ['.grok/sessions/workspace/' + id + '/summary.json']: JSON.stringify({ info: { id }, created_at: startedAt }),
    ['.grok/sessions/workspace/' + id + '/updates.jsonl']: 'grok-fixture',
    '.pi/agent/sessions/workspace/test.jsonl': 'pi-fixture',
    '.omp/agent/sessions/workspace/test.jsonl': 'omp-fixture',
    '.qwen/projects/workspace/chats/test.jsonl': 'qwen-fixture'
  };
  for (const [name, bytes] of Object.entries(sources)) {
    const file = path.join(home, name);
    await fs.mkdir(path.dirname(file), { recursive: true }); await fs.writeFile(file, bytes);
    await fs.utimes(file, new Date(0), new Date(0));
  }
  const first = await discoverExternalProviderHistory(home);
  assert.deepEqual(first.candidates.map(x => x.provider).sort(), ['claude', 'gemini', 'grok', 'omp', 'pi', 'qwen']);
  assert.deepEqual(first.failures, []);
  const again = await discoverExternalProviderHistory(home, { excludeKeys: new Set(first.candidates.map(x => x.key)) });
  assert.equal(again.candidates.length, 0);
  for (const [name, bytes] of Object.entries(sources)) assert.equal(await fs.readFile(path.join(home, name), 'utf8'), bytes);
  // A backlog from one provider cannot starve the others in a bounded pass.
  for (let i = 0; i < 24; i++) {
    const file = path.join(home, '.claude/projects/workspace/' + i.toString(16).padStart(8, '0') + '-1234-4234-8234-123456789abc.jsonl');
    await fs.writeFile(file, 'claude-backlog'); await fs.utimes(file, new Date(0), new Date(0));
  }
  const bounded = await discoverExternalProviderHistory(home);
  assert.equal(bounded.candidates.filter(x => x.provider === 'claude').length, 16);
  assert.equal(bounded.candidates.some(x => x.provider === 'qwen'), true);
  const claude = path.join(home, '.claude/projects/workspace/' + id + '.jsonl');
  await fs.utimes(claude, new Date(), new Date());
  assert.equal((await discoverExternalProviderHistory(home)).candidates.some(x => x.sourcePath === claude), false);
  await fs.unlink(claude); await fs.symlink(path.join(home, '.pi/agent/sessions/workspace/test.jsonl'), claude);
  assert.equal((await discoverExternalProviderHistory(home)).candidates.some(x => x.sourcePath === claude), false);
});
