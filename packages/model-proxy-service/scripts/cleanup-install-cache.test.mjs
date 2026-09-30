import assert from 'node:assert/strict';
import {
  mkdirSync,
  mkdtempSync,
  realpathSync,
  rmSync,
  symlinkSync,
  utimesSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';

import { planInstallCleanup } from './cleanup-install-cache.mjs';

test('keeps relative current, newest rollback releases, and live provider mappings', () => {
  const root = mkdtempSync(join(tmpdir(), 'proxy-retention-'));
  try {
    mkdirSync(join(root, 'releases'));
    for (const name of ['01', '02', '03', '04', '05']) {
      const p = join(root, 'releases', name);
      mkdirSync(p);
      utimesSync(p, 1, 1);
    }
    symlinkSync('releases/01', join(root, 'current'));
    assert.deepEqual(planInstallCleanup(root, [join(root, 'releases/02/node_modules/codex')]), [
      join(realpathSync(root), 'releases/03'),
    ]);
  } finally {
    rmSync(root, { recursive: true });
  }
});

test('only removes old verified Node download archives, preserving runtime and response history', () => {
  const root = mkdtempSync(join(tmpdir(), 'proxy-retention-'));
  try {
    const runtimes = join(root, 'runtimes');
    mkdirSync(runtimes);
    const runtime = join(runtimes, 'node-v22.23.2-darwin-arm64');
    mkdirSync(join(runtime, 'bin'), { recursive: true });
    writeFileSync(join(runtime, 'bin/node'), '#!/bin/sh\necho v22.23.2\n', { mode: 0o755 });
    const archive = runtime + '.tar.gz';
    writeFileSync(archive, 'download');
    utimesSync(archive, 1, 1);
    mkdirSync(join(root, 'runtime/responses-transport-cache'), { recursive: true });
    const history = join(root, 'runtime/responses-transport-cache/history.json');
    writeFileSync(history, '{}');
    assert.deepEqual(planInstallCleanup(root, []), [
      join(realpathSync(root), 'runtimes', 'node-v22.23.2-darwin-arm64.tar.gz'),
    ]);
    writeFileSync(join(runtime, 'bin/node'), '#!/bin/sh\necho v22.20.0\n', { mode: 0o755 });
    assert.deepEqual(planInstallCleanup(root, []), []);
  } finally {
    rmSync(root, { recursive: true });
  }
});

test('does not prune fresh releases or symlinked directories', () => {
  const root = mkdtempSync(join(tmpdir(), 'proxy-retention-'));
  try {
    mkdirSync(join(root, 'releases'));
    for (const name of ['01', '02', '03']) mkdirSync(join(root, 'releases', name));
    symlinkSync(tmpdir(), join(root, 'releases/00'));
    assert.deepEqual(planInstallCleanup(root, []), []);
  } finally {
    rmSync(root, { recursive: true });
  }
});

test('preserves configured and live old Node runtimes; removes only unreferenced old installs', () => {
  const root = mkdtempSync(join(tmpdir(), 'proxy-retention-'));
  try {
    const runtimes = join(root, 'runtimes');
    mkdirSync(runtimes);
    const old = join(runtimes, 'node-v22.20.0-darwin-arm64');
    const latest = join(runtimes, 'node-v22.23.2-darwin-arm64');
    mkdirSync(old);
    mkdirSync(latest);
    utimesSync(old, 1, 1);
    utimesSync(latest, 1, 1);
    assert.deepEqual(planInstallCleanup(root, [join(old, 'bin/node')]), []);
    assert.deepEqual(planInstallCleanup(root, []), [
      join(realpathSync(root), 'runtimes', 'node-v22.20.0-darwin-arm64'),
    ]);
  } finally {
    rmSync(root, { recursive: true });
  }
});
