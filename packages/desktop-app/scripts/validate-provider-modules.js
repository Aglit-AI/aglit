#!/usr/bin/env node

/**
 * Validates that provider modules (Gemini, Claude, Codex, Qwen) can be invoked successfully.
 * This catches dependency resolution issues like the unicorn-magic@0.1.0 vs 0.3.0 mismatch
 * that broke Gemini CLI when npm-run-path@6 couldn't find traversePathUp export.
 *
 * Usage: node scripts/validate-provider-modules.js [--packaged]
 *
 * Without --packaged: validates ~/.aglit-ai/provider-modules (dev mode)
 * With --packaged: validates the packaged app's provider modules
 */

const { spawn } = require('child_process');
const fs = require('fs');
const path = require('path');
const os = require('os');

const TIMEOUT_MS = 15000;  // Using temp HOME bypasses OAuth token refresh delays

// Provider configurations
const PROVIDERS = [
  {
    name: 'gemini',
    displayName: 'Gemini CLI',
    entryPoint: 'dist/index.js',
    versionArg: '--help',  // --help is faster than --version for Gemini
    versionPattern: /^\d+\.\d+\.\d+/,
    successPattern: /Usage: gemini/,  // Check for help output instead
    required: true,
  },
  {
    name: 'claude',
    displayName: 'Claude Code',
    entryPoint: 'cli.js',
    versionArg: '--version',
    versionPattern: /^\d+\.\d+\.\d+/,
    required: false,
  },
  {
    name: 'codex',
    displayName: 'Codex',
    entryPoint: 'bin/codex.js',
    versionArg: '--version',
    versionPattern: /^\d+\.\d+\.\d+/,
    required: false,
  },
  {
    name: 'qwen',
    displayName: 'Qwen Code',
    entryPoint: 'cli.js',
    versionArg: '--version',
    versionPattern: /^\d+\.\d+\.\d+/,
    required: false,
  },
];

function findNodeRuntime(isPackaged) {
  if (isPackaged) {
    // For packaged app, use the bundled node runtime
    const appPath = path.join(
      __dirname,
      '..',
      '..',
      '..',
      'release',
      'mac-arm64',
      'Aglit AI.app',
      'Contents',
      'Resources',
      'app.asar.unpacked',
      'dist-electron',
      'runtime',
      'node'
    );
    if (fs.existsSync(appPath)) {
      return appPath;
    }
    // Fallback to installed app
    const installedAppPath = '/Applications/Aglit AI.app/Contents/Resources/app.asar.unpacked/dist-electron/runtime/node';
    if (fs.existsSync(installedAppPath)) {
      return installedAppPath;
    }
  }

  // For dev mode, use system node
  return process.execPath;
}

function findProviderModulesPath(isPackaged) {
  // Provider modules are always installed to ~/.aglit-ai/provider-modules
  return path.join(os.homedir(), '.aglit-ai', 'provider-modules');
}

async function validateProvider(provider, nodeRuntime, providerModulesPath) {
  const providerPath = path.join(providerModulesPath, provider.name);
  const entryPath = path.join(providerPath, provider.entryPoint);

  console.log(`\n🔍 Validating ${provider.displayName}...`);
  console.log(`   Path: ${providerPath}`);

  // Check if provider directory exists
  if (!fs.existsSync(providerPath)) {
    if (provider.required) {
      console.error(`❌ ${provider.displayName} not found at ${providerPath}`);
      return { success: false, error: 'NOT_FOUND' };
    }
    console.log(`   ⚠️  ${provider.displayName} not installed (optional)`);
    return { success: true, skipped: true };
  }

  // Check if entry point exists
  if (!fs.existsSync(entryPath)) {
    console.error(`❌ Entry point not found: ${entryPath}`);
    return { success: false, error: 'ENTRY_NOT_FOUND' };
  }

  // Try to invoke the provider
  console.log(`   Invoking: ${nodeRuntime} ${entryPath} ${provider.versionArg}`);

  return new Promise((resolve) => {
    let output = '';
    let resolved = false;

    // Use a temporary HOME to avoid OAuth token refresh delays
    // Gemini CLI can take 30+ seconds if it tries to refresh tokens
    const tempHome = path.join(os.tmpdir(), `gemini-validate-${process.pid}`);
    const tempGeminiDir = path.join(tempHome, '.gemini');
    try {
      fs.mkdirSync(tempGeminiDir, { recursive: true });
      fs.writeFileSync(path.join(tempGeminiDir, '.gemini.json'), '{}');
      fs.writeFileSync(path.join(tempGeminiDir, 'settings.json'), '{}');
    } catch {
      // Ignore errors, fall back to real HOME
    }

    const child = spawn(nodeRuntime, [entryPath, provider.versionArg], {
      env: {
        ...process.env,
        CI: 'true',
        TERM: 'dumb',
        HOME: tempHome,
      },
      stdio: ['ignore', 'pipe', 'pipe'],
    });

    const timeout = setTimeout(() => {
      if (!resolved) {
        resolved = true;
        child.kill('SIGKILL');
        // If we got enough output before timeout, check it
        if (output.length > 0) {
          const result = checkOutput(provider, output);
          if (result.success) {
            resolve(result);
            return;
          }
        }
        console.error(`❌ Timed out after ${TIMEOUT_MS}ms`);
        resolve({ success: false, error: 'TIMEOUT' });
      }
    }, TIMEOUT_MS);

    child.stdout.on('data', (data) => {
      output += data.toString();
      // Early success check
      if (!resolved) {
        const result = checkOutput(provider, output);
        if (result.success) {
          resolved = true;
          clearTimeout(timeout);
          child.kill('SIGTERM');
          resolve(result);
        }
      }
    });

    child.stderr.on('data', (data) => {
      output += data.toString();
      // Check for errors in stderr
      if (!resolved && hasKnownError(output)) {
        resolved = true;
        clearTimeout(timeout);
        child.kill('SIGTERM');
        resolve(checkOutput(provider, output));
      }
    });

    child.on('close', (code) => {
      clearTimeout(timeout);
      if (!resolved) {
        resolved = true;
        const result = checkOutput(provider, output, code);
        resolve(result);
      }
    });

    child.on('error', (err) => {
      clearTimeout(timeout);
      if (!resolved) {
        resolved = true;
        console.error(`❌ Failed to spawn: ${err.message}`);
        resolve({ success: false, error: 'SPAWN_ERROR', details: err.message });
      }
    });
  });
}

function hasKnownError(output) {
  return (
    output.includes('does not provide an export named') ||
    output.includes('Cannot find module') ||
    output.includes('SyntaxError')
  );
}

function checkOutput(provider, output, exitCode = null) {
  // Check for specific dependency errors
  if (output.includes('does not provide an export named')) {
    const match = output.match(/does not provide an export named '(\w+)'/);
    const exportName = match ? match[1] : 'unknown';
    console.error(`❌ Module export error: missing '${exportName}'`);
    console.error(`   This usually means a transitive dependency version mismatch.`);
    console.error(`   Try: rm -rf ~/.aglit-ai/provider-modules/${provider.name} && node scripts/install-provider-modules.js`);
    return { success: false, error: 'EXPORT_MISSING', details: exportName };
  }

  if (output.includes('Cannot find module')) {
    const match = output.match(/Cannot find module '([^']+)'/);
    const moduleName = match ? match[1] : 'unknown';
    console.error(`❌ Module not found: ${moduleName}`);
    return { success: false, error: 'MODULE_NOT_FOUND', details: moduleName };
  }

  if (output.includes('SyntaxError')) {
    console.error(`❌ Syntax error in provider module`);
    console.error(`   ${output.slice(0, 500)}`);
    return { success: false, error: 'SYNTAX_ERROR' };
  }

  // Check for success pattern (if defined) or version pattern
  if (provider.successPattern && provider.successPattern.test(output)) {
    const versionMatch = output.match(provider.versionPattern);
    const version = versionMatch ? versionMatch[0] : null;
    console.log(`   ✅ ${provider.displayName}${version ? ` v${version}` : ''} - OK`);
    return { success: true, version };
  }

  // Check if version was output
  if (exitCode === 0 || provider.versionPattern.test(output.trim())) {
    const versionMatch = output.match(provider.versionPattern);
    const version = versionMatch ? versionMatch[0] : 'unknown';
    console.log(`   ✅ ${provider.displayName} v${version} - OK`);
    return { success: true, version };
  }

  // Non-zero exit without recognized error
  if (exitCode !== null && exitCode !== 0) {
    console.error(`❌ Exit code ${exitCode}`);
    if (output.length > 0) {
      console.error(`   Output: ${output.slice(0, 500)}`);
    }
    return { success: false, error: 'EXIT_CODE', details: exitCode };
  }

  // No definitive result yet
  return { success: false, pending: true };
}

async function main() {
  const args = process.argv.slice(2);
  const isPackaged = args.includes('--packaged');

  console.log('🔧 Provider Module Validator');
  console.log(`   Mode: ${isPackaged ? 'packaged app' : 'development'}`);

  const nodeRuntime = findNodeRuntime(isPackaged);
  const providerModulesPath = findProviderModulesPath(isPackaged);

  console.log(`   Node runtime: ${nodeRuntime}`);
  console.log(`   Provider modules: ${providerModulesPath}`);

  if (!fs.existsSync(nodeRuntime)) {
    console.error(`\n❌ Node runtime not found: ${nodeRuntime}`);
    process.exit(1);
  }

  if (!fs.existsSync(providerModulesPath)) {
    console.error(`\n❌ Provider modules directory not found: ${providerModulesPath}`);
    console.error(`   Run: node scripts/install-provider-modules.js`);
    process.exit(1);
  }

  const results = [];

  for (const provider of PROVIDERS) {
    const result = await validateProvider(provider, nodeRuntime, providerModulesPath);
    results.push({ provider: provider.name, ...result });
  }

  // Summary
  console.log('\n' + '='.repeat(50));
  console.log('VALIDATION SUMMARY');
  console.log('='.repeat(50));

  const failed = results.filter(r => !r.success && !r.skipped);
  const passed = results.filter(r => r.success && !r.skipped);
  const skipped = results.filter(r => r.skipped);

  for (const r of passed) {
    console.log(`  ✅ ${r.provider}${r.version ? ` (v${r.version})` : ''}`);
  }
  for (const r of skipped) {
    console.log(`  ⚠️  ${r.provider} (skipped - not installed)`);
  }
  for (const r of failed) {
    console.log(`  ❌ ${r.provider}: ${r.error}${r.details ? ` - ${r.details}` : ''}`);
  }

  console.log('');

  if (failed.length > 0) {
    console.error(`❌ ${failed.length} provider(s) failed validation`);
    console.error('');
    console.error('To fix, try reinstalling provider modules:');
    console.error('  rm -rf ~/.aglit-ai/provider-modules');
    console.error('  node scripts/install-provider-modules.js');
    process.exit(1);
  }

  console.log(`✅ All ${passed.length} provider(s) validated successfully`);
  process.exit(0);
}

main().catch(err => {
  console.error('Unexpected error:', err);
  process.exit(1);
});
