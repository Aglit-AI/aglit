const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const {
  pruneDevGenerations,
  referenced,
  runtimeStatePaths,
  assertNoCompilerLease,
  readDurableState,
  legacyWindowsController,
} = require('./prune-dev-generations');

test('binds the observed legacy positional controller to exact live PID and creation time', () => {
  const owner = {
    pid: 2136,
    watcherId: 'ae14fb50-7590-4c6a-9aa5-1214e2b4c1a7',
    startedAt: '2026-09-25T18:08:31.629Z',
  };
  const script = 'C:/Users/User/Projects/aglit-ai/packages/desktop-app/scripts/launch-electron.js';
  const controller =
    'C:/Users/User/Projects/aglit-ai/packages/desktop-app/dist-dev-electron/generations/9fe37e45-6f1a-4589-bda8-eabfedc97d6d/desktop-app/electron/runtime-supervisor.js';
  const executablePath = 'C:/Users/User/AppData/Roaming/Aglit AI (Dev)/runtime/node.exe';
  const live = {
    pid: 2136,
    createdAt: '2026-09-25T18:08:31.5273660Z',
    executablePath,
    commandLine: `"${executablePath}" ${script} ${controller}`,
  };
  const exists = file => file === script || file === controller || file === executablePath;
  assert.equal(legacyWindowsController(owner, live, exists), controller);
  assert.equal(legacyWindowsController(owner, null, exists), '');
  for (const changed of [
    { ...live, pid: 2137 },
    { ...live, createdAt: '2026-09-25T18:08:32Z' },
    { ...live, createdAt: '2026-09-25T18:08:30Z' },
    { ...live, createdAt: 'unknown' },
    { ...live, executablePath: executablePath.replace('node.exe', 'other.exe') },
    { ...live, commandLine: live.commandLine.replace('launch-electron.js', 'other.js') },
    { ...live, commandLine: live.commandLine.replace(controller, 'relative/controller.js') },
    {
      ...live,
      commandLine: live.commandLine.replace(controller, controller.replace('aglit-ai/', 'other/')),
    },
    { ...live, commandLine: `${live.commandLine} --controller other` },
    { ...live, commandLine: `${live.commandLine}"` },
  ])
    assert.throws(() => legacyWindowsController(owner, changed, exists), /ownership unknown/);
  assert.throws(() => legacyWindowsController(owner, live, () => false), /ownership unknown/);
  assert.throws(
    () => legacyWindowsController({ ...owner, unknown: true }, live, exists),
    /ownership unknown/
  );
  assert.throws(
    () => legacyWindowsController({ ...owner, watcherId: 'unknown' }, live, exists),
    /ownership unknown/
  );
});

test('collects unused builds but preserves open runtimes, rollback builds and embedded session data', () => {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'dev-retention-')));
  try {
    const dirs = [1, 2, 3, 4].map(i => {
      const dir = path.join(root, `00000000-0000-0000-0000-${String(i).padStart(12, '0')}`);
      fs.mkdirSync(path.join(dir, 'desktop-app'), { recursive: true });
      fs.utimesSync(dir, i, i);
      return dir;
    });
    fs.mkdirSync(path.join(dirs[1], 'desktop-app', '.hermes-home'));
    const results = pruneDevGenerations(root, {
      apply: true,
      keep: 1,
      now: 10000000,
      getReferences: () => dirs[2] + '/desktop-app/main.js',
      getControllerReference: () => '',
      getDurableReferences: () => '',
      validateCandidate: () => {},
    });
    assert.equal(results.filter(result => result.action === 'removed').length, 1);
    assert.equal(fs.existsSync(dirs[0]), false);
    for (const dir of dirs.slice(1)) assert.equal(fs.existsSync(dir), true);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('a new runtime reference between inventory and deletion prevents collection', () => {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'dev-retention-')));
  try {
    const old = path.join(root, '00000000-0000-0000-0000-000000000001');
    const recent = path.join(root, '00000000-0000-0000-0000-000000000002');
    for (const dir of [old, recent]) fs.mkdirSync(path.join(dir, 'runtime'), { recursive: true });
    fs.utimesSync(old, 1, 1);
    let scans = 0;
    const result = pruneDevGenerations(root, {
      apply: true,
      keep: 1,
      now: Date.now(),
      getReferences: () => (++scans === 1 ? '' : old + '/runtime/node'),
      getControllerReference: () => '',
      getDurableReferences: () => '',
      validateCandidate: () => {},
    });
    assert.equal(result[1].reason, 'runtime-reference-recheck');
    assert.equal(fs.existsSync(old), true);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('preserves an adopted controller referenced by the active launcher', () => {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'dev-retention-')));
  try {
    const old = path.join(root, '00000000-0000-0000-0000-000000000001');
    const recent = path.join(root, '00000000-0000-0000-0000-000000000002');
    for (const dir of [old, recent])
      fs.mkdirSync(path.join(dir, 'desktop-app'), { recursive: true });
    fs.utimesSync(old, 1, 1);
    const result = pruneDevGenerations(root, {
      apply: true,
      keep: 1,
      now: Date.now(),
      getReferences: () => '',
      getControllerReference: () =>
        path.join(old, 'desktop-app', 'electron', 'runtime-supervisor.js'),
      getDurableReferences: () => '',
      validateCandidate: () => {},
    });
    assert.equal(result[1].reason, 'runtime-reference');
    assert.equal(fs.existsSync(old), true);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('protects exact cwd, lsof records and platform-normalized paths without matching siblings', () => {
  assert.equal(referenced('/tmp/generation', '/tmp/generation'), true);
  assert.equal(referenced('n/tmp/generation\n', '/tmp/generation'), true);
  assert.equal(referenced('cwd=/tmp/generation\n', '/tmp/generation'), true);
  assert.equal(referenced('/tmp/generation-other/runtime/node', '/tmp/generation'), false);
  assert.equal(referenced('/other/tmp/generation/runtime/node', '/tmp/generation'), false);
  const windows = 'C:\\Builds\\Generation';
  assert.equal(referenced('c:/builds/generation/runtime/node.exe', windows, 'win32'), true);
  assert.equal(referenced(JSON.stringify({ path: windows }), windows, 'win32'), true);
  assert.equal(referenced('C:\\Builds\\Generation-other', windows, 'win32'), false);
});

test('uses owning Windows roaming state and refuses an unknown state location', () => {
  assert.deepEqual(runtimeStatePaths('win32', { APPDATA: 'C:\\Users\\Test\\AppData\\Roaming' }), [
    'C:\\Users\\Test\\AppData\\Roaming\\Aglit AI\\deploy\\runtime-generations.json',
    'C:\\Users\\Test\\AppData\\Roaming\\Aglit AI (Dev)\\deploy\\runtime-generations.json',
  ]);
  assert.throws(() => runtimeStatePaths('win32', {}), /state location unknown/);
  assert.equal(
    runtimeStatePaths('win32', {
      APPDATA: 'C:\\Users\\Test\\AppData\\Roaming',
      AGLIT_USER_DATA_PATH: 'C:\\Apps\\Own Data',
    }).at(-1),
    'C:\\Apps\\Own Data\\deploy\\runtime-generations.json'
  );
  assert.throws(
    () => runtimeStatePaths('win32', { APPDATA: 'C:\\AppData' }, '', ['relative']),
    /must be absolute/
  );
});

function fixture(run) {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'dev-retention-')));
  const old = path.join(root, '00000000-0000-0000-0000-000000000001');
  const recent = path.join(root, '00000000-0000-0000-0000-000000000002');
  try {
    for (const dir of [old, recent]) fs.mkdirSync(path.join(dir, 'runtime'), { recursive: true });
    fs.utimesSync(old, 1, 1);
    run({
      root,
      old,
      options: {
        apply: true,
        keep: 1,
        getReferences: () => '',
        getControllerReference: () => '',
        getDurableReferences: () => '',
        validateCandidate: () => {},
      },
    });
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
}

test('a durable supervisor pin acquired after inventory preserves the old build', () => {
  fixture(({ root, old, options }) => {
    let scans = 0;
    const results = pruneDevGenerations(root, {
      ...options,
      getDurableReferences: () => (++scans === 1 ? '' : JSON.stringify({ path: old })),
    });
    assert.equal(results[1].reason, 'runtime-reference-recheck');
    assert.equal(fs.existsSync(old), true);
  });
});

test('failed runtime or durable inventory refuses removal', () => {
  fixture(({ root, old, options }) => {
    assert.throws(
      () =>
        pruneDevGenerations(root, {
          ...options,
          getReferences: () => {
            throw new Error('inventory unavailable');
          },
        }),
      /inventory unavailable/
    );
    let scans = 0;
    assert.throws(
      () =>
        pruneDevGenerations(root, {
          ...options,
          getDurableReferences: () => {
            if (++scans > 1) throw new Error('state unreadable');
            return '';
          },
        }),
      /state unreadable/
    );
    assert.equal(fs.existsSync(old), true);
  });
});

test('locked native dependency protects the complete generation before removal', () => {
  fixture(({ root, old, options }) => {
    fs.writeFileSync(path.join(old, 'runtime', 'node.exe'), 'locked fixture');
    const results = pruneDevGenerations(root, {
      ...options,
      validateCandidate: () => {
        throw new Error('locked dependency');
      },
    });
    assert.equal(results[1].reason, 'locked-or-inaccessible-dependency');
    assert.equal(fs.readFileSync(path.join(old, 'runtime', 'node.exe'), 'utf8'), 'locked fixture');
  });
});

test('native dependency acquired during final refresh refuses partial collection', () => {
  fixture(({ root, old, options }) => {
    let validations = 0;
    assert.throws(
      () =>
        pruneDevGenerations(root, {
          ...options,
          validateCandidate: () => {
            if (++validations > 1) throw new Error('new mapping');
          },
        }),
      /new mapping/
    );
    assert.equal(fs.existsSync(path.join(old, 'runtime')), true);
  });
});

test('unexpected links to runtime data preserve compiler generations', () => {
  fixture(({ root, old, options }) => {
    fs.symlinkSync(
      path.join(root, '00000000-0000-0000-0000-000000000002'),
      path.join(old, 'runtime', 'linked-home'),
      'junction'
    );
    const results = pruneDevGenerations(root, options);
    assert.equal(results[1].reason, 'embedded-runtime-data');
    assert.equal(fs.existsSync(old), true);
  });
});

test('bounded batches retain a disposition for every deferred compiler generation', () => {
  fixture(({ root, old, options }) => {
    const oldest = path.join(root, '00000000-0000-0000-0000-000000000003');
    fs.mkdirSync(path.join(oldest, 'runtime'), { recursive: true });
    fs.utimesSync(oldest, 0, 0);
    const results = pruneDevGenerations(root, { ...options, maxCandidates: 1 });
    assert.equal(results.length, 3);
    assert.equal(results[1].action, 'removed');
    assert.equal(results[2].reason, 'inspection-budget');
    assert.equal(fs.existsSync(oldest), true);
    assert.equal(fs.existsSync(old), false);
  });
});

test('unknown named output stays represented and intact beside eligible UUID builds', () => {
  fixture(({ root, options }) => {
    const unknown = path.join(root, 'squad-unverified');
    fs.mkdirSync(path.join(unknown, 'runtime'), { recursive: true });
    const result = pruneDevGenerations(root, options);
    assert.equal(result.at(-1).reason, 'unexpected-generation-entry');
    assert.equal(fs.existsSync(unknown), true);
  });
});

test('an active compiler lease defers collection without touching old output', () => {
  fixture(({ root, old, options }) => {
    assert.throws(
      () =>
        pruneDevGenerations(root, {
          ...options,
          getReferences: () => {
            assertNoCompilerLease('node C:\\project\\scripts\\build-electron-main.js');
            return '';
          },
        }),
      /build lease is active/
    );
    assert.equal(fs.existsSync(old), true);
  });
});

test('a watcher mapping of compiler source is not an active compiler lease', () => {
  fixture(({ root, old, options }) => {
    const results = pruneDevGenerations(root, {
      ...options,
      getReferences: () => 'n/project/scripts/build-electron-main.js\n',
    });
    assert.equal(results[1].action, 'removed');
    assert.equal(fs.existsSync(old), false);
  });
});

test('a pin acquired during final native inspection prevents removal', () => {
  fixture(({ root, old, options }) => {
    let validations = 0;
    let pinned = false;
    const result = pruneDevGenerations(root, {
      ...options,
      validateCandidate: () => {
        if (++validations === 2) pinned = true;
      },
      getDurableReferences: () => (pinned ? JSON.stringify({ path: old }) : ''),
    });
    assert.equal(result[1].reason, 'runtime-reference-recheck');
    assert.equal(fs.existsSync(old), true);
  });
});

test('authoritative SQLite selections survive removed legacy supervisor files and refresh', () => {
  const { DatabaseSync } = require('node:sqlite');
  fixture(({ root, old, options }) => {
    const dbPath = path.join(root, 'storage-v2.sqlite');
    const db = new DatabaseSync(dbPath);
    try {
      db.exec('PRAGMA journal_mode = WAL');
      db.exec(
        'CREATE TABLE storage_entries(namespace TEXT, key TEXT, value TEXT, deleted INTEGER)'
      );
      db.prepare('INSERT INTO storage_entries VALUES (?, ?, ?, 0)').run(
        'deploy',
        'runtime-generations',
        JSON.stringify({ path: old })
      );
      const before = fs.readFileSync(dbPath);
      assert.equal(referenced(readDurableState(root), old), true);
      assert.deepEqual(fs.readFileSync(dbPath), before);
      db.prepare('UPDATE storage_entries SET deleted = 1').run();
      assert.equal(referenced(readDurableState(root), old), false);
      db.prepare('UPDATE storage_entries SET deleted = 0').run();
      db.prepare('UPDATE storage_entries SET value = ?').run('{}');
      let validations = 0;
      const result = pruneDevGenerations(root, {
        ...options,
        getDurableReferences: () => readDurableState(root),
        validateCandidate: () => {
          if (++validations === 2)
            db.prepare('UPDATE storage_entries SET value = ?').run(JSON.stringify({ path: old }));
        },
      });
      assert.equal(result[1].reason, 'runtime-reference-recheck');
      assert.equal(fs.existsSync(old), true);
    } finally {
      db.close();
    }
  });
});

test('legacy namespace pins are read and malformed or unreadable durable storage fails closed', () => {
  fixture(({ root, old, options }) => {
    fs.writeFileSync(
      path.join(root, 'deploy.json'),
      JSON.stringify({ 'runtime-generations': { path: old } })
    );
    assert.equal(referenced(readDurableState(root), old), true);
    fs.writeFileSync(path.join(root, 'deploy.json'), '{');
    assert.throws(() => readDurableState(root));
    fs.unlinkSync(path.join(root, 'deploy.json'));
    fs.writeFileSync(path.join(root, 'storage-v2.sqlite'), 'invalid database');
    assert.throws(() =>
      pruneDevGenerations(root, { ...options, getDurableReferences: () => readDurableState(root) })
    );
    assert.equal(fs.existsSync(old), true);
  });
});
