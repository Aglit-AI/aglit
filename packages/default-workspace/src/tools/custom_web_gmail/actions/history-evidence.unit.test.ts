import assert from 'node:assert/strict';
import test from 'node:test';
import vm from 'node:vm';
import {
  gmailSearchEvidenceScript,
  gmailOpenUniqueThreadScript,
  gmailThreadEvidenceScript,
  isStableGmailSearchEvidence,
} from './history-evidence';

const query = 'in:sent newer_than:7d';
function fixture(
  options: {
    count?: number;
    empty?: boolean;
    loading?: boolean;
    hash?: string;
    input?: string;
    subject?: string;
    threadId?: string;
    bodies?: string[];
  } = {}
) {
  let clicks = 0;
  const subject = options.subject ?? 'Project update';
  const text = (value: string, attributes: Record<string, string> = {}) => ({
    textContent: value,
    innerText: value,
    getAttribute: (name: string) => attributes[name] ?? null,
  });
  const rows = Array.from({ length: options.count ?? 1 }, () => ({
    getAttribute: (name: string) => (name === 'data-legacy-thread-id' ? 'thread-1' : null),
    querySelector: (selector: string) =>
      selector.includes('.bog') ? text(subject) : text('Mike', { email: 'mike@example.com' }),
    click: () => {
      clicks += 1;
    },
  }));
  const messages = (options.bodies ?? ['Progress completed']).map(body => ({
    getAttribute: () => 'message-1',
    querySelector: (selector: string) =>
      selector === '.a3s' ? text(body) : text('Mike', { email: 'mike@example.com' }),
  }));
  const main = {
    innerText: options.empty ? 'No conversations found.' : 'Messages',
    querySelectorAll: (selector: string) => (selector === 'tr.zA' ? rows : messages),
    querySelector: (selector: string) =>
      selector.includes('aria-busy')
        ? options.loading
          ? {}
          : null
        : selector === '[aria-label="Older"]'
          ? null
          : selector === 'h2.hP'
            ? text(subject)
            : text('', { 'data-legacy-thread-id': options.threadId ?? 'thread-1' }),
  };
  const context = {
    location: {
      hostname: 'mail.google.com',
      pathname: '/mail/u/0/',
      hash: options.hash ?? '#search/' + encodeURIComponent(query),
    },
    document: {
      querySelector: (selector: string) =>
        selector === '[role="main"]' ? main : { value: options.input ?? query },
    },
  };
  return { run: (script: string) => vm.runInNewContext(script, context), clicks: () => clicks };
}

test('search exposes loaded bounded evidence and real thread identity', () => {
  const result = fixture({ count: 11, hash: '#search/in%3Asent+newer_than%3A7d' }).run(
    gmailSearchEvidenceScript(query, 0)
  );
  assert.equal(result.verified, true);
  assert.equal(result.empty, false);
  assert.equal(result.hasMore, true);
  assert.equal(result.messages.length, 10);
  assert.equal(result.messages[0].threadId, 'thread-1');
});

test('navigation, stale query, loading and wrong account never prove empty history', () => {
  for (const options of [{ count: 0 }, { input: 'other' }, { loading: true }, { hash: '#inbox' }]) {
    const result = fixture(options).run(gmailSearchEvidenceScript(query, 0));
    assert.equal(result.verified, false);
    assert.equal(result.empty, false);
    assert.equal(result.messages.length, 0);
  }
  assert.equal(fixture().run(gmailSearchEvidenceScript(query, 1)).verified, false);
});

test('an explicitly loaded no-results state establishes verified empty search', () => {
  const result = fixture({ count: 0, empty: true }).run(gmailSearchEvidenceScript(query, 0));
  assert.equal(result.verified, true);
  assert.equal(result.empty, true);
});

test('deep-linked results with an empty editor require two stable loaded reads', () => {
  const result = fixture({ input: '' }).run(gmailSearchEvidenceScript(query, 0));
  assert.equal(result.verified, true);
  assert.equal(isStableGmailSearchEvidence(undefined, result), false);
  assert.equal(isStableGmailSearchEvidence(result, result), true);
  assert.equal(isStableGmailSearchEvidence(result, { ...result, verified: false }), false);
  assert.equal(isStableGmailSearchEvidence(result, { ...result, query: 'other' }), false);
  assert.equal(isStableGmailSearchEvidence(result, { ...result, messages: [] }), false);
  assert.equal(fixture({ count: 0, input: '' }).run(gmailSearchEvidenceScript(query, 0)).verified, false);
});

test('Gmail editor separator whitespace does not invalidate the matching loaded query', () => {
  assert.equal(fixture({ input: query + ' ' }).run(gmailSearchEvidenceScript(query, 0)).verified, true);
  assert.equal(fixture({ input: query + ' other' }).run(gmailSearchEvidenceScript(query, 0)).verified, false);
});

test('thread opening refuses ambiguous and changed selections', () => {
  for (const options of [{ count: 2 }, { subject: 'Changed' }]) {
    const view = fixture(options);
    assert.equal(view.run(gmailOpenUniqueThreadScript('Project update')).clicked, false);
    assert.equal(view.clicks(), 0);
  }
  const view = fixture();
  assert.equal(view.run(gmailOpenUniqueThreadScript('Project update')).clicked, true);
  assert.equal(view.clicks(), 1);
});

test('thread read verifies selected identity and reports bounded or collapsed content', () => {
  const script = gmailThreadEvidenceScript('Project update', 'thread-1', query, 0);
  assert.equal(fixture().run(script).verified, false);
  assert.equal(fixture({ hash: '#search/thread', threadId: 'wrong' }).run(script).verified, false);
  assert.equal(fixture({ hash: '#search/thread', subject: 'wrong' }).run(script).verified, false);
  const result = fixture({ hash: '#search/thread', bodies: ['a'.repeat(5000), ''] }).run(script);
  assert.equal(result.verified, true);
  assert.equal(result.hasMore, true);
  assert.equal(result.messages[0].body.length, 4000);
  assert.equal(result.messages[0].bodyTruncated, true);
  assert.equal(result.messages[1].bodyLoaded, false);
});
