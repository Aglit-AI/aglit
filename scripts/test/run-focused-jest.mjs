#!/usr/bin/env node

import { spawnSync } from 'node:child_process';
import { createRequire } from 'node:module';
import path from 'node:path';
import process from 'node:process';

import { parseFocusedJestArgs } from './focused-jest-args.mjs';

const repoRoot = path.resolve(import.meta.dirname, '..', '..');
let absoluteTestFiles;
let passthroughOptions;
try {
  ({ testFiles: absoluteTestFiles, passthroughOptions } = parseFocusedJestArgs(
    process.argv.slice(2),
    repoRoot
  ));
} catch (error) {
  console.error(error.message);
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

