#!/usr/bin/env node
/**
 * Run e2e tests with coverage for directly-imported code.
 *
 * IMPORTANT: This only collects coverage for code that tests import directly
 * (e.g., test harness, utility functions). Server-side code hit via HTTP
 * requests to localhost is NOT covered because it runs in a separate process.
 *
 * To get server-side coverage, you would need to:
 * 1. Instrument the server build with Istanbul/nyc
 * 2. Run the instrumented server with NODE_V8_COVERAGE
 * 3. Merge the coverage reports
 *
 * Usage:
 *   pnpm run test:e2e:coverage [-- jest-args...]
 */

const { execSync } = require('child_process');
const path = require('path');

console.log('');
console.log('╔══════════════════════════════════════════════════════════════╗');
console.log('║           E2E Tests with Coverage                            ║');
console.log('╚══════════════════════════════════════════════════════════════╝');
console.log('');
console.log('ℹ️  Coverage is collected for directly-imported code only.');
console.log('   Server-side code hit via HTTP is NOT covered.');
console.log('');

const jestArgs = process.argv.slice(2).join(' ');

try {
  execSync(
    `pnpm exec jest --config jest.e2e.config.js --coverage ${jestArgs}`,
    { stdio: 'inherit', cwd: path.join(__dirname, '..') }
  );
} catch (e) {
  process.exit(1);
}
