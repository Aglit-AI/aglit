#!/usr/bin/env node

const fs = require('fs');
const path = require('path');
const { spawn } = require('child_process');

const root = path.resolve(__dirname, '..');
const packagesDir = path.join(root, 'packages');

// Color codes for console output
const colors = {
  reset: '\x1b[0m',
  bright: '\x1b[1m',
  dim: '\x1b[2m',
  red: '\x1b[31m',
  green: '\x1b[32m',
  yellow: '\x1b[33m',
  blue: '\x1b[34m',
  magenta: '\x1b[35m',
  cyan: '\x1b[36m',
};

// Assign unique colors to each package
const labelColors = [colors.cyan, colors.magenta, colors.yellow, colors.blue, colors.green];

function findDeployablePackages() {
  const dirs = fs.readdirSync(packagesDir, { withFileTypes: true })
    .filter(entry => entry.isDirectory())
    .map(entry => entry.name);

  const deployable = [];

  dirs.forEach(dir => {
    const packageJsonPath = path.join(packagesDir, dir, 'package.json');
    if (!fs.existsSync(packageJsonPath)) {
      return;
    }
    try {
      const pkg = JSON.parse(fs.readFileSync(packageJsonPath, 'utf8'));
      if (pkg.scripts && pkg.scripts.deploy) {
        deployable.push({ name: pkg.name || dir, dir });
      }
    } catch (error) {
      console.error(`⚠️  Failed to read package.json for ${dir}:`, error.message);
    }
  });

  return deployable;
}

function getShortLabel(packageName) {
  // Convert @aglit-ai/desktop-app to DESKTOP, etc.
  const name = packageName.replace('@aglit-ai/', '').replace(/-app$/, '');
  return name.toUpperCase();
}

function runDeployParallel(packageName, label, color) {
  return new Promise((resolve, reject) => {
    console.log(`${color}[${label}]${colors.reset} 🚀 Starting deployment...`);

    const child = spawn('npm', ['run', 'deploy', '--workspace', packageName], {
      cwd: root,
      stdio: ['pipe', 'pipe', 'pipe'],
      shell: true
    });

    child.stdout.on('data', (data) => {
      const lines = data.toString().split(/\r?\n/);
      lines.forEach(line => {
        const trimmed = line.trimEnd();
        if (trimmed.length > 0) {
          console.log(`${color}[${label}]${colors.reset} ${trimmed}`);
        }
      });
    });

    child.stderr.on('data', (data) => {
      const lines = data.toString().split(/\r?\n/);
      lines.forEach(line => {
        const trimmed = line.trimEnd();
        if (trimmed.length > 0) {
          console.error(`${color}[${label}]${colors.reset} ${trimmed}`);
        }
      });
    });

    child.on('close', code => {
      if (code === 0) {
        console.log(`${color}[${label}]${colors.reset} ${colors.green}✅ Deployment succeeded${colors.reset}`);
        resolve({ packageName, success: true });
      } else {
        console.error(`${color}[${label}]${colors.reset} ${colors.red}❌ Deployment failed (exit code ${code})${colors.reset}`);
        resolve({ packageName, success: false, code });
      }
    });

    child.on('error', err => {
      console.error(`${color}[${label}]${colors.reset} ${colors.red}❌ Error: ${err.message}${colors.reset}`);
      resolve({ packageName, success: false, error: err });
    });
  });
}

(async () => {
  try {
    const deployable = findDeployablePackages();
    if (deployable.length === 0) {
      console.log('ℹ️  No workspaces with a "deploy" script were found.');
      return;
    }

    console.log(`${colors.bright}🚀 Starting parallel deployment for ${deployable.length} packages...${colors.reset}\n`);

    // Run all deployments in parallel
    const deployPromises = deployable.map((pkg, index) => {
      const label = getShortLabel(pkg.name);
      const color = labelColors[index % labelColors.length];
      return runDeployParallel(pkg.name, label, color);
    });

    const results = await Promise.all(deployPromises);

    // Summary
    console.log(`\n${colors.bright}📊 Deployment Summary:${colors.reset}`);
    const succeeded = results.filter(r => r.success);
    const failed = results.filter(r => !r.success);

    succeeded.forEach(r => {
      console.log(`  ${colors.green}✅ ${r.packageName}${colors.reset}`);
    });
    failed.forEach(r => {
      console.log(`  ${colors.red}❌ ${r.packageName}${colors.reset}`);
    });

    if (failed.length > 0) {
      console.error(`\n${colors.red}❌ ${failed.length} deployment(s) failed.${colors.reset}`);
      process.exit(1);
    }

    console.log(`\n${colors.green}🎉 All ${succeeded.length} deployments completed successfully!${colors.reset}`);
  } catch (error) {
    console.error(`${colors.red}❌ Deployment process failed: ${error.message}${colors.reset}`);
    process.exit(1);
  }
})();
