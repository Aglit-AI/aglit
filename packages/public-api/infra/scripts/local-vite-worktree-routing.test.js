'use strict';

const assert = require('node:assert/strict');
const test = require('node:test');
const { resolveViteCacheSurface, resolveChatDocumentShellPath } = require('./local-vite-worktree-routing');

test('isolates each worktree surface dependency cache', () => {
  for (const surface of ['desktop', 'app', 'web']) {
    assert.equal(resolveViteCacheSurface(`/.cache/vite/${surface}/deps/react.js?v=1`), surface);
  }
  for (const path of ['/.cache/private.json', '/.cache/vite/unknown/deps/react.js', '/api/chats']) {
    assert.equal(resolveViteCacheSurface(path), null);
  }
});

test('chat documents use the authenticated remote shell and retain query parameters', () => {
  for (const method of ['GET', 'HEAD']) {
    assert.equal(resolveChatDocumentShellPath('/chats?agentId=mike', { accept: 'text/html' }, method), '/remote-access?agentId=mike');
    assert.equal(resolveChatDocumentShellPath('/chats/session-1/', { accept: 'text/html' }, method), '/remote-access');
  }
});

test('chat API reads, writes and event streams retain their paths', () => {
  for (const accept of ['application/json', 'text/event-stream', '*/*']) {
    assert.equal(resolveChatDocumentShellPath('/chats/active', { accept }), null);
  }
  assert.equal(resolveChatDocumentShellPath('/chats/session-1/messages', { accept: 'text/html' }), null);
  assert.equal(resolveChatDocumentShellPath('/chats/session-1', { accept: 'text/html' }, 'POST'), null);
});