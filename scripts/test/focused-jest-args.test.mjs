import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { after, test } from 'node:test';

import { parseFocusedJestArgs } from './focused-jest-args.mjs';

const root = fs.mkdtempSync(path.join(os.tmpdir(), 'aglit-focused-jest-'));
const testFile = 'packages/desktop-app/api/src/example.test.ts';
const otherTestFile = 'packages/desktop-app/api/src/other.spec.ts';
for (const file of [testFile, otherTestFile, 'package.json']) {
  fs.mkdirSync(path.dirname(path.join(root, file)), { recursive: true });
  fs.writeFileSync(path.join(root, file), file.endsWith('.json') ? '{}' : '');
}
after(() => fs.rmSync(root, { recursive: true, force: true }));
const parse = args => parseFocusedJestArgs(args, root);

test('normalizes and deduplicates explicit test files and removes pnpm separators', () => {
  assert.deepEqual(parse(['--', testFile, path.join(root, testFile), otherTestFile]), {
    testFiles: [path.join(root, testFile), path.join(root, otherTestFile)],
    passthroughOptions: [],
  });
});

for (const flag of ['-t', '--testNamePattern']) {
  for (const pattern of ['package.json', otherTestFile, 'packages', 'handles spaces']) {
    test(`${flag} consumes its pattern even when it resembles a file or directory: ${pattern}`, () => {
      assert.deepEqual(parse([flag, pattern, testFile]), {
        testFiles: [path.join(root, testFile)],
        passthroughOptions: [`--testNamePattern=${pattern}`],
      });
    });
  }
}

test('preserves inline options and consumes separate scalar values in order', () => {
  assert.deepEqual(parse([testFile, '--testTimeout', '5000', '--maxWorkers', '1', '--silent', '--seed=123']), {
    testFiles: [path.join(root, testFile)],
    passthroughOptions: ['--testTimeout=5000', '--maxWorkers=1', '--silent', '--seed=123'],
  });
});

test('does not treat config and output paths as test files', () => {
  assert.deepEqual(parse(['--config', 'package.json', '--outputFile', otherTestFile, testFile]), {
    testFiles: [path.join(root, testFile)],
    passthroughOptions: ['--config=package.json', `--outputFile=${otherTestFile}`],
  });
});

test('rejects directories, missing files, and ambiguous bare option values before running Jest', () => {
  for (const value of ['packages', 'missing.test.ts', '5000']) {
    assert.throws(() => parse([testFile, value]), /requires an existing test file/);
  }
});

test('rejects an empty scope and option values cannot masquerade as the test selection', () => {
  for (const args of [[], ['--'], ['-t', testFile], ['--config', 'package.json']]) {
    assert.throws(() => parse(args), /Usage:/);
  }
});

test('rejects missing option values and unsupported short options', () => {
  for (const flag of ['-t', '--testNamePattern', '--testTimeout', '--maxWorkers']) {
    assert.throws(() => parse([testFile, flag]), /requires a value/);
    assert.throws(() => parse([testFile, flag, '--silent']), /requires a value/);
  }
  assert.throws(() => parse([testFile, '-w', '1']), /Unsupported short Jest option/);
});

// Run the actual CLI against a temporary fixture. The stand-in resource wrapper
// records the invocation instead of loading Jest or starting test workers.
fs.mkdirSync(path.join(root, 'scripts/test'), { recursive: true });
fs.mkdirSync(path.join(root, 'scripts/dev'), { recursive: true });
fs.mkdirSync(path.join(root, 'node_modules/jest/bin'), { recursive: true });
for (const file of ['run-focused-jest.mjs', 'focused-jest-args.mjs']) {
  fs.copyFileSync(path.join(import.meta.dirname, file), path.join(root, 'scripts/test', file));
}
fs.writeFileSync(path.join(root, 'node_modules/jest/bin/jest.js'), '');
fs.writeFileSync(
  path.join(root, 'scripts/dev/low-resource-run.js'),
  'console.log(JSON.stringify(process.argv.slice(2)));'
);
const runCli = args => spawnSync(process.execPath, [path.join(root, 'scripts/test/run-focused-jest.mjs'), ...args], {
  cwd: root,
  encoding: 'utf8',
  timeout: 5000,
});

test('CLI routes a file-like test name to one project with serial execution', () => {
  const result = runCli(['--', testFile, '-t', 'package.json']);
  assert.equal(result.status, 0, result.stderr);
  assert.match(result.stdout, /project=desktop-api files=1/);
  const args = JSON.parse(result.stdout.trim().split('\n').at(-1));
  assert.deepEqual(args, [
    '--', process.execPath, path.join(root, 'node_modules/jest/bin/jest.js'),
    '--config', path.join(root, 'packages/desktop-app/api/jest.focused.config.js'),
    '--runInBand', '--no-watchman', '--testNamePattern=package.json',
    '--runTestsByPath', path.join(root, testFile),
  ]);
});

test('CLI preserves an explicit worker choice', () => {
  const result = runCli([testFile, '--maxWorkers', '1']);
  assert.equal(result.status, 0, result.stderr);
  const args = JSON.parse(result.stdout.trim().split('\n').at(-1));
  assert.ok(args.includes('--maxWorkers=1'));
  assert.ok(!args.includes('--runInBand'));
});

test('CLI rejects mixed projects and directory selections before starting the resource wrapper', () => {
  for (const args of [[testFile, 'package.json'], ['packages']]) {
    const result = runCli(args);
    assert.equal(result.status, 2);
    assert.equal(result.stdout, '');
    assert.match(result.stderr, /one Jest project|existing test file/);
  }
});
