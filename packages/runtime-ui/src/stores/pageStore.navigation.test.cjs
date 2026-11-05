const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { transformSync } = require('esbuild');

function load() {
  const module = { exports: {} };
  const code = transformSync(fs.readFileSync(path.join(__dirname, 'pageStore.ts'), 'utf8'), {
    loader: 'ts', format: 'cjs',
  }).code;
  vm.runInNewContext(code, { module, exports: module.exports, Set, Date,
    require(id) {
      assert.equal(id, 'zustand');
      return { create(initialize) {
        let state;
        const set = update => { state = { ...state, ...(typeof update === 'function' ? update(state) : update) }; };
        state = initialize(set, () => state);
        return { getState: () => state };
      } };
    },
  });
  return module.exports;
}

test('saved legacy navigation and deep-link view IDs return to chat', () => {
  const { usePageStore } = load();
  for (const view of ['aglits', 'skills', 'agents', 'tools-builtin', 'tools-custom',
    'tools-mcp', 'security-sessions', 'apps', 'browser', 'container']) {
    usePageStore.getState().setCurrentView('tasks');
    usePageStore.getState().setCurrentView(view);
    assert.equal(usePageStore.getState().currentView, 'new-chat', view);
  }
});

test('current chat, task and local setup navigation remains available', () => {
  const { usePageStore } = load();
  for (const view of ['new-chat', 'chat', 'home', 'tasks', 'local-employee-setup']) {
    usePageStore.getState().setCurrentView(view);
    assert.equal(usePageStore.getState().currentView, view);
  }
  usePageStore.getState().requestTaskNavigation('task-1');
  assert.equal(usePageStore.getState().consumeTaskNavigation().taskId, 'task-1');
  assert.equal(usePageStore.getState().consumeTaskNavigation(), null);
});
