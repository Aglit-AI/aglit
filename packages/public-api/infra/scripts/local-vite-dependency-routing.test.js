'use strict';

const assert = require('node:assert/strict');
const test = require('node:test');
const { isWebAppViteDepPath, isDesktopViteDepPath } = require('./local-vite-dependency-routing');

test('selects the owning Vite surface for isolated and legacy dependency URLs', () => {
  for (const url of [
    '/.cache/vite/desktop/deps/react.js?v=9231546a',
    '/node_modules/.vite-desktop/deps/react.js?v=1',
  ]) {
    assert.equal(isDesktopViteDepPath(url), true);
    assert.equal(isWebAppViteDepPath(url), false);
  }
  for (const url of [
    '/.cache/vite/app/deps/react.js?v=1',
    '/node_modules/.vite-web-app/deps/react.js?v=1',
  ]) {
    assert.equal(isWebAppViteDepPath(url), true);
    assert.equal(isDesktopViteDepPath(url), false);
  }
});

test('does not classify other caches or protected routes as Vite dependencies', () => {
  for (const url of [
    null, '', '/.cache/private.json', '/.cache/vite/desktop/deps-other/react.js',
    '/.cache/vite/app/deps-other/react.js', '/employees/device/chats',
    '/remote-access/api/chats', '/api/users/me', '/chats',
  ]) {
    assert.equal(isWebAppViteDepPath(url), false);
    assert.equal(isDesktopViteDepPath(url), false);
  }
});