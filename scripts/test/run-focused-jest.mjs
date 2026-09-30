#!/usr/bin/env node

import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';
import process from 'node:process';

const repoRoot = path.resolve(import.meta.dirname, '..', '..');
// `pnpm <script> -- ...` forwards the separator to Node for this script. Never pass that
// separator through to Jest: it would turn every later safety option into a positional pattern.
const inputArgs = process.argv.slice(2).filter(value => value !== '--');
const isTestFileArgument = value => {
  if (value.startsWith('-')) return false;
  const resolved = path.resolve(repoRoot, value);
  return /\.(?:test|spec)\.[cm]?[jt]sx?$/.test(value) || fs.existsSync(resolved);
};
const testFiles = inputArgs.filter(isTestFileArgument);

if (testFiles.length === 0) {
  console.error('Usage: pnpm test:focused -- <test-file> [jest options]');
  process.exit(2);
}

const projects = [
  {
    name: 'desktop-api',
    prefix: path.join(repoRoot, 'packages', 'desktop-app', 'api') + path.sep,
    config: path.join(repoRoot, 'packages', 'desktop-app', 'api', 'jest.focused.config.js'),
  },
  {
    name: 'desktop-app',
    prefix: path.join(repoRoot, 'packages', 'desktop-app') + path.sep,
    config: path.join(repoRoot, 'packages', 'desktop-app', 'jest.config.js'),
  },
  {
    name: 'web-app',
    prefix: path.join(repoRoot, 'packages', 'web-app') + path.sep,
    config: path.join(repoRoot, 'packages', 'web-app', 'jest.config.cjs'),
  },
  {
    name: 'public-api',
    prefix: path.join(repoRoot, 'packages', 'public-api') + path.sep,
    config: path.join(repoRoot, 'packages', 'public-api', 'jest.config.js'),
  },
  {
    name: 'mobile-app',
    prefix: path.join(repoRoot, 'packages', 'mobile-app') + path.sep,
    config: path.join(repoRoot, 'packages', 'mobile-app', 'jest.config.js'),
  },
];

const absoluteTestFiles = testFiles.map(value => path.resolve(repoRoot, value));
const selectedProjects = new Set(
  absoluteTestFiles.map(
    file => projects.find(project => file.startsWith(project.prefix))?.name ?? 'root'
  )
);

if (selectedProjects.size !== 1) {
  console.error(
    `Focused tests must belong to one Jest project at a time; received: ${Array.from(selectedProjects).join(', ')}`
  );
  process.exit(2);
}

const selectedName = Array.from(selectedProjects)[0];
const selectedProject = projects.find(project => project.name === selectedName);
const config = selectedProject?.config ?? path.join(repoRoot, 'jest.config.js');
const rawPassthroughOptions = inputArgs.filter(value => !isTestFileArgument(value));
const passthroughOptions = [];
for (let index = 0; index < rawPassthroughOptions.length; index += 1) {
  const value = rawPassthroughOptions[index];
  if (value === '-t') {
    const pattern = rawPassthroughOptions[index + 1];
    if (!pattern || pattern.startsWith('-')) {
      console.error('Focused Jest -t requires a test name pattern.');
      process.exit(2);
    }
    passthroughOptions.push(`--testNamePattern=${pattern}`);
    index += 1;
    continue;
  }
  if (value.startsWith('-') && !value.startsWith('--')) {
    console.error(
      `Unsupported short Jest option ${value}; use its long form so pnpm cannot reinterpret it.`
    );
    process.exit(2);
  }
  passthroughOptions.push(value);
}
const require = createRequire(import.meta.url);
const jestBin = require.resolve('jest/bin/jest');
const hasExplicitWorkerChoice = passthroughOptions.some(
  value => value === '--runInBand' || value.startsWith('--maxWorkers')
);

console.log(
  `[focused-jest] project=${selectedName} files=${absoluteTestFiles.length} runnerLimits=config`
);

const result = spawnSync(
  process.execPath,
  [
    path.join(repoRoot, 'scripts', 'dev', 'low-resource-run.js'),
    '--',
    process.execPath,
    jestBin,
    '--config',
    config,
    ...(hasExplicitWorkerChoice ? [] : ['--runInBand']),
    '--no-watchman',
    ...passthroughOptions,
    '--runTestsByPath',
    ...absoluteTestFiles,
  ],
  {
    cwd: repoRoot,
    env: process.env,
    stdio: 'inherit',
  }
);

if (result.error) {
  console.error(result.error.message);
  process.exit(1);
}
process.exit(result.status ?? 1);
