import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { delimiter, join } from 'node:path';
import test from 'node:test';
import { getReviewFeedbackDraft, recordReviewPublication } from './dev-swarm-publication';

test('review feedback routes only to the app chat in the verified publication receipt', {
  skip: process.platform === 'win32',
}, async context => {
  const directory = mkdtempSync(join(tmpdir(), 'review-publication-'));
  context.after(() => rmSync(directory, { recursive: true, force: true }));
  const git = (...args: string[]) => execFileSync('git', ['-C', directory, ...args], {
    encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'],
  }).trimEnd();
  const file = 'review.txt';
  const chat = {
    employeeId: 'publisher',
    sessionId: '76543210-1234-4321-9876-123456789abc',
    codexThreadId: '00112233-4455-6677-8899-aabbccddeeff',
  };
  git('init');
  git('config', 'user.email', 'fixture@example.invalid');
  git('config', 'user.name', 'Review fixture');
  git('config', 'commit.gpgsign', 'false');
  git('config', 'core.hooksPath', join(directory, 'no-hooks'));
  git('remote', 'add', 'origin', 'https://github.com/example/review-fixture.git');
  writeFileSync(join(directory, file), 'original\n');
  git('add', file);
  git('commit', '-m', 'Base');
  const base = git('rev-parse', 'HEAD');
  writeFileSync(join(directory, file), 'original\nnew line\n');
  git('add', file);
  const message = `Add review line\n\nCodex-Thread-Id: ${chat.codexThreadId}`;
  git('commit', '-m', message);
  const head = git('rev-parse', 'HEAD');
  const patch = git('diff', base, head, '--', file);
  const pin = { pullRequest: 45, base, head };
  const pull = { number: pin.pullRequest, state: 'open', base: { sha: base }, head: { sha: head } };
  const repo = 'repos/example/review-fixture';
  const files = [{ filename: file, additions: 1, deletions: 0, patch: patch.slice(patch.indexOf('@@ ')) }];
  const responses = {
    [repo]: { default_branch: 'master' },
    [`${repo}/branches/master`]: { name: 'master', commit: { sha: base } },
    [`${repo}/branches/dev-swarm`]: { name: 'dev-swarm', commit: { sha: head } },
    [`${repo}/pulls?state=open&head=example%3Adev-swarm&base=master`]: [pull],
    [`${repo}/pulls/45`]: pull,
    [`${repo}/pulls/45/files?per_page=100&page=1`]: files,
    [`${repo}/issues/45/comments?per_page=100&sort=created&direction=desc`]: [],
    [`${repo}/compare/${base}...${head}?per_page=100`]: {
      merge_base_commit: { sha: base }, files, total_commits: 1,
      commits: [{ sha: head, commit: { message, committer: { date: '2026-01-01T00:00:00Z' } } }],
    },
  };
  writeFileSync(join(directory, 'gh'), `#!/usr/bin/env node
const responses = ${JSON.stringify(responses)};
const endpoint = process.argv[5];
if (!Object.hasOwn(responses, endpoint)) {
  console.error('Unexpected GitHub fixture endpoint: ' + endpoint);
  process.exit(1);
}
process.stdout.write(JSON.stringify(responses[endpoint]));
`, { mode: 0o700 });
  const originalPath = process.env.PATH;
  context.after(() => {
    if (originalPath === undefined) delete process.env.PATH;
    else process.env.PATH = originalPath;
  });
  process.env.PATH = [directory, originalPath].join(delimiter);

  const receipts = new Map<string, unknown>();
  const storage = {
    async get<Value>(namespace: string, key: string) {
      return (receipts.get(`${namespace}/${key}`) as Value | undefined) ?? null;
    },
    async putIfAbsent(namespace: string, key: string, value: unknown) {
      const id = `${namespace}/${key}`;
      if (!receipts.has(id)) receipts.set(id, value);
    },
  };
  const scope = { ownerId: 'owner', deviceId: 'device', projectId: 'project' };
  const anchor = { path: file, line: 2, side: 'head' } as const;
  const draft = (reviewPin = pin, line: Parameters<typeof getReviewFeedbackDraft>[4] = anchor, receiptScope = scope) =>
    getReviewFeedbackDraft(storage, receiptScope, directory, reviewPin, line);
  const record = (publisher: typeof chat) => recordReviewPublication(
    storage, scope, directory, pin.pullRequest, head, publisher, async () => {},
  );
  assert.equal(await draft(), undefined);
  await assert.rejects(record({ ...chat, codexThreadId: 'wrong-thread' }), /not published by this chat/);
  await record(chat);
  await assert.rejects(record({ ...chat, sessionId: 'different-chat' }), /belongs to a different chat/);
  const destination = await draft();
  assert.equal(destination?.session_id, chat.sessionId);
  assert.equal(destination?.employee_id, chat.employeeId);
  assert.ok(destination?.context.includes(`commit ${head}`));
  assert.equal(await draft({ ...pin, base: head }), undefined);
  assert.equal(await draft({ ...pin, pullRequest: 46 }), undefined);
  assert.equal(await draft(pin, { ...anchor, line: 1 }), undefined);
  assert.equal(await draft(pin, { ...anchor, side: 'base' }), undefined);
  assert.equal(await draft(pin, anchor, { ...scope, deviceId: 'other-device' }), undefined);
});
