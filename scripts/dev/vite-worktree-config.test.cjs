const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { test } = require('node:test');
const { resolveViteWorktreeConfig } = require('./vite-worktree-config.cjs');

test('worktrees and surfaces write separate caches even with shared dependencies', t => {
  const temp = fs.mkdtempSync(path.join(os.tmpdir(), 'aglit-vite-worktrees-'));
  t.after(() => fs.rmSync(temp, { recursive: true, force: true }));
  const first = path.join(temp, 'first', 'packages', 'desktop-app');
  const second = path.join(temp, 'second', 'packages', 'desktop-app');
  const sharedDependencies = path.join(temp, 'dependencies');
  fs.mkdirSync(sharedDependencies);
  for (const root of [first, second]) {
    fs.mkdirSync(root, { recursive: true });
    fs.symlinkSync(sharedDependencies, path.join(root, 'node_modules'), 'dir');
  }
  const configs = [
    resolveViteWorktreeConfig(first, 'desktop', {}, 5174),
    resolveViteWorktreeConfig(second, 'desktop', {}, 5174),
    resolveViteWorktreeConfig(first, 'app', {}, 6173),
  ];
  for (const [index, config] of configs.entries()) {
    fs.mkdirSync(config.cacheDir, { recursive: true });
    fs.writeFileSync(path.join(config.cacheDir, 'probe'), String(index));
    assert.equal(config.root, config.envDir);
  }
  assert.deepEqual(
    configs.map(config => fs.readFileSync(path.join(config.cacheDir, 'probe'), 'utf8')),
    ['0', '1', '2']
  );
  assert.deepEqual(fs.readdirSync(sharedDependencies), []);
});

test('explicit worktree ports take priority and stay strict for every surface', () => {
  for (const [surface, canonical, legacy] of [
    ['desktop', 'AGLIT_LOCAL_DESKTOP_VITE_PORT', 'VITE_DESKTOP_APP_PORT'],
    ['app', 'AGLIT_LOCAL_APP_VITE_PORT', 'VITE_APP_PORT'],
    ['web', 'AGLIT_LOCAL_WEB_VITE_PORT', 'VITE_WEB_APP_PORT'],
  ]) {
    const root = path.resolve('worktree', 'packages', surface);
    assert.deepEqual(
      resolveViteWorktreeConfig(root, surface, { [canonical]: ' 5294 ', [legacy]: '5295' }, 5174)
        .server,
      { port: 5294, strictPort: true }
    );
    assert.equal(
      resolveViteWorktreeConfig(root, surface, { [legacy]: '5295' }, 5174).server.port,
      5295
    );
    assert.equal(resolveViteWorktreeConfig(root, surface, {}, 5174).server.port, 5174);
  }
});

test('invalid ports fail before serving instead of selecting another worktree port', () => {
  for (const value of ['0', '-1', '65536', '5174suffix', '1.5']) {
    assert.throws(
      () =>
        resolveViteWorktreeConfig(
          path.resolve('worktree'),
          'desktop',
          { VITE_DESKTOP_APP_PORT: value },
          5174
        ),
      /Invalid Vite port/
    );
  }
  assert.throws(
    () => resolveViteWorktreeConfig('relative', 'desktop', {}, 5174),
    /absolute package root/
  );
});
