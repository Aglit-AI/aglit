import fs from 'node:fs';
import path from 'node:path';

// Consume option values before classifying paths. A test name, config, or output
// path may itself name an existing file (or even end in .test.ts).
const valueOptions = new Set([
  '--testNamePattern',
  '--testTimeout',
  '--maxWorkers',
  '--maxConcurrency',
  '--config',
  '--env',
  '--testEnvironment',
  '--testEnvironmentOptions',
  '--outputFile',
  '--coverageDirectory',
  '--coverageProvider',
  '--reporters',
  '--seed',
  '--openHandlesTimeout',
]);

export function parseFocusedJestArgs(inputArgs, repoRoot) {
  const testFiles = [];
  const passthroughOptions = [];
  for (let index = 0; index < inputArgs.length; index += 1) {
    const value = inputArgs[index];
    // pnpm forwards this separator to Node; Jest must not receive it.
    if (value === '--') continue;
    if (value === '-t' || valueOptions.has(value)) {
      const optionValue = inputArgs[index + 1];
      if (!optionValue || optionValue.startsWith('-')) {
        throw new Error(`Focused Jest ${value} requires a value; use --option=value for values beginning with '-'.`);
      }
      passthroughOptions.push(`${value === '-t' ? '--testNamePattern' : value}=${optionValue}`);
      index += 1;
      continue;
    }
    if (value.startsWith('-')) {
      if (!value.startsWith('--')) {
        throw new Error(
          `Unsupported short Jest option ${value}; use its long form so pnpm cannot reinterpret it.`
        );
      }
      passthroughOptions.push(value);
      continue;
    }
    const resolved = path.resolve(repoRoot, value);
    let isFile = false;
    try {
      isFile = fs.statSync(resolved).isFile();
    } catch (error) {
      if (error.code !== 'ENOENT' && error.code !== 'ENOTDIR') throw error;
    }
    if (!isFile) {
      throw new Error(
        `Focused Jest requires an existing test file: ${value}. For other Jest option values, use --option=value.`
      );
    }
    testFiles.push(resolved);
  }
  if (testFiles.length === 0) {
    throw new Error('Usage: pnpm test:focused -- <test-file> [jest options]');
  }
  return { testFiles: [...new Set(testFiles)], passthroughOptions };
}
