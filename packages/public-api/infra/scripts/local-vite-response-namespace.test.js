'use strict';

const assert = require('node:assert/strict');
const test = require('node:test');
const { namespaceDesktopViteResponse } = require('./local-vite-response-namespace');

test('namespaces desktop Vite entrypoints and transitive imports', () => {
  const source = [
    '<script type="module" src="/@vite/client"></script>',
    '<script type="module" src="/src/main.tsx?t=1"></script>',
    'import virtual from "/@id/virtual:example";',
    'import RefreshRuntime from "/@react-refresh";',
    'import value from "/@fs/Users/admin/project/value.ts";',
    'import dep from "/node_modules/.vite-desktop/deps/react.js?v=1";',
    'import worktreeDep from "/.cache/vite/desktop/deps/react.js?v=2";',
    'import preview from "/api/src/services/agent/terminal-action-preview.tsx";',
  ].join('\n');

  const result = namespaceDesktopViteResponse(source);
  assert.match(result, /\/remote-access\/@vite\/client/);
  assert.match(result, /\/remote-access\/src\/main\.tsx\?t=1/);
  assert.match(result, /\/remote-access\/@react-refresh/);
  assert.match(result, /\/remote-access\/@id\/virtual:example/);
  assert.match(result, /\/remote-access\/@fs\/Users\/admin\/project\/value\.ts/);
  assert.match(result, /\/remote-access\/node_modules\/\.vite-desktop\/deps\/react\.js\?v=1/);
  assert.match(result, /\/remote-access\/\.cache\/vite\/desktop\/deps\/react\.js\?v=2/);
  assert.match(result, /\/remote-access\/api\/src\/services\/agent\/terminal-action-preview\.tsx/);
});

test('does not double-prefix namespaced modules or alter runtime API paths', () => {
  const source = [
    'import "/remote-access/src/main.tsx";',
    'fetch("/remote-access/api/chats/session")',
    'fetch("/api/users/me/devices")',
    'pathname.replace(/@vite\\/client$/, "")',
  ].join('\n');

  assert.equal(namespaceDesktopViteResponse(source), source);
});

test('namespaces isolated desktop dependency imports without changing app caches', () => {
  const source = 'import React from "/.cache/vite/desktop/deps/react.js?v=9231546a";';
  const expected = 'import React from "/remote-access/.cache/vite/desktop/deps/react.js?v=9231546a";';
  assert.equal(namespaceDesktopViteResponse(source), expected);
  assert.equal(namespaceDesktopViteResponse(expected), expected);
  for (const source of [
    'import React from "/.cache/vite/app/deps/react.js?v=1";',
    'fetch("/.cache/private.json")',
  ]) {
    assert.equal(namespaceDesktopViteResponse(source), source);
  }
});
