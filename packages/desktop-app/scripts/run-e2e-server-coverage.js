#!/usr/bin/env node
/**
 * Run e2e tests with full server-side coverage collection.
 *
 * This script:
 * 1. Starts the standalone test server with V8 coverage enabled
 * 2. Waits for the server to be ready
 * 3. Runs the e2e tests against the server
 * 4. Gracefully shuts down the server (to flush coverage)
 * 5. Converts V8 coverage to lcov format using c8
 *
 * Usage:
 *   pnpm run test:e2e:server-coverage [-- jest-args...]
 */

const { spawn, execSync } = require('child_process');
const path = require('path');
const fs = require('fs');

const COVERAGE_DIR = path.join(__dirname, '..', 'coverage-server');
const SERVER_PORT = 49118;
const SERVER_SCRIPT = path.join(__dirname, '..', 'api', 'dist', 'standalone', 'test-server.js');

async function waitForServer(url, maxAttempts = 30, delayMs = 500) {
  for (let i = 0; i < maxAttempts; i++) {
    try {
      const res = await fetch(url);
      if (res.ok) return true;
    } catch {
      // Server not ready yet
    }
    await new Promise(r => setTimeout(r, delayMs));
  }
  return false;
}

async function main() {
  console.log('');
  console.log('╔══════════════════════════════════════════════════════════════╗');
  console.log('║       E2E Tests with Server-Side Coverage                    ║');
  console.log('╚══════════════════════════════════════════════════════════════╝');
  console.log('');

  // Clean coverage directory
  if (fs.existsSync(COVERAGE_DIR)) {
    fs.rmSync(COVERAGE_DIR, { recursive: true });
  }
  fs.mkdirSync(COVERAGE_DIR, { recursive: true });

  console.log('📦 Starting standalone test server with coverage...');
  console.log(`   Coverage dir: ${COVERAGE_DIR}`);
  console.log(`   Server port: ${SERVER_PORT}`);
  console.log('');

  // Start server with V8 coverage
  const server = spawn('node', [SERVER_SCRIPT], {
    env: {
      ...process.env,
      NODE_V8_COVERAGE: COVERAGE_DIR,
      SERVER_PORT: String(SERVER_PORT),
      PORT: String(SERVER_PORT),
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  });

  server.stdout.on('data', data => process.stdout.write(data));
  server.stderr.on('data', data => process.stderr.write(data));

  // Wait for server to be ready
  const healthUrl = `http://localhost:${SERVER_PORT}/health`;
  console.log(`⏳ Waiting for server at ${healthUrl}...`);

  const ready = await waitForServer(healthUrl);
  if (!ready) {
    console.error('❌ Server failed to start');
    server.kill('SIGTERM');
    process.exit(1);
  }

  console.log('✅ Server is ready\n');

  // Run e2e tests
  const jestArgs = process.argv.slice(2).join(' ');
  let testExitCode = 0;

  try {
    console.log('🧪 Running e2e tests...\n');
    execSync(
      `SERVER_PORT=${SERVER_PORT} pnpm exec jest --config jest.e2e.config.js ${jestArgs}`,
      { stdio: 'inherit', cwd: path.join(__dirname, '..') }
    );
  } catch (e) {
    testExitCode = e.status || 1;
    console.error(`\n⚠️  Some tests failed (exit code: ${testExitCode})`);
  }

  // Gracefully shutdown server to flush coverage
  console.log('\n🛑 Shutting down server...');
  server.kill('SIGTERM');

  // Wait for server to exit
  await new Promise(resolve => {
    server.on('exit', resolve);
    setTimeout(resolve, 5000); // Timeout after 5s
  });

  // Check for coverage files
  const coverageFiles = fs.readdirSync(COVERAGE_DIR).filter(f => f.endsWith('.json'));
  if (coverageFiles.length === 0) {
    console.log('⚠️  No coverage files generated');
    process.exit(testExitCode);
  }

  console.log(`📊 Found ${coverageFiles.length} coverage file(s)`);

  // Convert V8 coverage to lcov using c8
  console.log('📈 Generating coverage report...\n');
  try {
    execSync(
      `npx c8 report --reporter=text --reporter=lcov --reporter=html --temp-directory="${COVERAGE_DIR}" --reports-dir="${COVERAGE_DIR}/report"`,
      { stdio: 'inherit', cwd: path.join(__dirname, '..') }
    );
    console.log(`\n✅ Coverage report generated at: ${COVERAGE_DIR}/report/`);
  } catch (e) {
    console.error('⚠️  Failed to generate coverage report:', e.message);
  }

  process.exit(testExitCode);
}

main().catch(err => {
  console.error('Fatal error:', err);
  process.exit(1);
});
