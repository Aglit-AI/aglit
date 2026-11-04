const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const { test } = require('node:test');
const vm = require('node:vm');
const ts = require('typescript');
const React = require('react');
const { act, create } = require('react-test-renderer');

const compiled = ts.transpileModule(
  readFileSync(`${__dirname}/useRemoteBootstrapRouteTransition.ts`, 'utf8'),
  { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020 } }
).outputText;
const exported = {};
vm.runInNewContext(compiled, { exports: exported, require });

function fixture(initialTarget) {
  const commits = [];
  let settle;
  function Surface({ target }) {
    const [error, setError] = React.useState('employee unavailable');
    const [pending, setPending] = React.useState(false);
    const [runtimeReady, setRuntimeReady] = React.useState(true);
    exported.useRemoteBootstrapRouteTransition(target, employeeChanged => {
      setError(null);
      setPending(true);
      if (employeeChanged) setRuntimeReady(false);
    });
    settle = (nextError, ready = false) => {
      setError(nextError);
      setRuntimeReady(ready);
      setPending(false);
    };
    const view = pending ? 'loading' : error || 'chat';
    // Layout effects observe every committed frame, before passive bootstrap.
    React.useLayoutEffect(() => { commits.push({ target, view, runtimeReady }); });
    return React.createElement('div', null, view);
  }
  let renderer;
  act(() => { renderer = create(React.createElement(Surface, { target: initialTarget })); });
  return {
    commits,
    navigate(target) {
      commits.length = 0;
      act(() => renderer.update(React.createElement(Surface, { target })));
      return commits;
    },
    settle(error, ready) { act(() => settle(error, ready)); },
    close() { act(() => renderer.unmount()); },
  };
}

test('opening another recent chat clears unavailable before its first committed frame', () => {
  const f = fixture({ deviceId: 'a', view: 'chat', sessionId: 'old' });
  const frames = f.navigate({ deviceId: 'a', view: 'chat', sessionId: 'recent' });
  assert.equal(frames.length, 1);
  assert.equal(frames[0].view, 'loading');
  assert.equal(frames[0].runtimeReady, true);
  f.settle(null, true);
  assert.equal(f.commits.at(-1).view, 'chat');
  f.close();
});

test('employee navigation through a link resets old readiness before any new frame', () => {
  const f = fixture({ deviceId: 'a', view: 'chat', sessionId: 'old' });
  const frames = f.navigate({ deviceId: 'b', view: 'new-chat', sessionId: null });
  assert.deepEqual(frames.map(({ view, runtimeReady }) => ({ view, runtimeReady })),
    [{ view: 'loading', runtimeReady: false }]);
  f.settle('employee unavailable', false);
  assert.equal(f.commits.at(-1).view, 'employee unavailable');
  f.settle('access denied', false);
  assert.equal(f.commits.at(-1).view, 'access denied');
  assert.equal(f.commits.at(-1).runtimeReady, false);
  f.navigate({ deviceId: 'a', view: 'chat', sessionId: 'old' });
  assert.equal(f.commits[0].view, 'loading');
  f.close();
});

test('roster rerenders of the same target preserve its real unavailable result', () => {
  const target = { deviceId: 'a', view: 'chat', sessionId: 'old' };
  const f = fixture(target);
  assert.equal(f.navigate({ ...target })[0].view, 'employee unavailable');
  f.close();
});
