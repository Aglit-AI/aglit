#!/usr/bin/env node

const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawn, spawnSync, execSync } = require('child_process');

const root = path.resolve(__dirname, '..', '..');
const packagesDir = path.join(root, 'packages');

function loadEnvFile(envPath) {
  if (!fs.existsSync(envPath)) return;
  const contents = fs.readFileSync(envPath, 'utf8');
  contents.split(/\r?\n/).forEach(line => {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith('#')) return;
    const match = trimmed.match(/^([^=:#]+)=(.*)$/);
    if (!match) return;
    const key = match[1].trim();
    if (!key || process.env[key]) return;
    let value = match[2].trim();
    if (
      (value.startsWith('"') && value.endsWith('"')) ||
      (value.startsWith("'") && value.endsWith("'"))
    ) {
      value = value.slice(1, -1);
    }
    process.env[key] = value;
  });
}

function loadRootEnv() {
  loadEnvFile(path.join(root, '.env.shared'));
  loadEnvFile(path.join(root, '.env.production'));
  loadEnvFile(path.join(root, '.env.development'));
}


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
  // Temporary allowlist: only publish SDK (which itself publishes JS + TS clients).
  const allowedNames = new Set([
    '@aglit-ai/sdk',
    '@aglit-ai/web-app',
    '@aglit-ai/mobile-app',
    '@aglit-ai/public-api',
    '@aglit-ai/default-workspace',
  ]);
  // Desktop deploys are managed separately through the managed-computers rollout path.

  dirs.forEach(dir => {
    const packageJsonPath = path.join(packagesDir, dir, 'package.json');
    if (!fs.existsSync(packageJsonPath)) {
      return;
    }
    try {
      const pkg = JSON.parse(fs.readFileSync(packageJsonPath, 'utf8'));
      if (pkg.scripts && pkg.scripts.deploy && allowedNames.has(pkg.name || dir)) {
        deployable.push({ name: pkg.name || dir, dir });
      }
    } catch (error) {
      console.error(`⚠️  Failed to read package.json for ${dir}:`, error.message);
    }
  });

  return deployable;
}

function parseEnvList(value) {
  if (!value) {
    return [];
  }
  return value
    .split(',')
    .map(item => item.trim())
    .filter(Boolean)
    .map(item => item.toLowerCase());
}

function matchesPackageFilter(pkg, filters) {
  if (filters.length === 0) {
    return true;
  }
  const pkgName = (pkg.name || '').toLowerCase();
  const pkgDir = (pkg.dir || '').toLowerCase();
  return filters.some(filter => {
    if (filter.includes('/')) {
      return pkgName === filter;
    }
    if (filter.startsWith('@')) {
      return pkgName === filter;
    }
    return pkgDir === filter || pkgName.endsWith(`/${filter}`);
  });
}

function getShortLabel(packageName) {
  // Convert @aglit-ai/desktop-app to DESKTOP, etc.
  const name = packageName.replace('@aglit-ai/', '').replace(/-app$/, '');
  return name.toUpperCase();
}

function tmuxAvailable() {
  const probe = spawnSync('tmux', ['-V'], { stdio: 'ignore' });
  return probe.status === 0;
}

function buildDeployCommand(pkgName) {
  const cd = `cd '${root}'`;
  return `${cd} && pnpm --filter ${pkgName} run deploy`;
}

function runDeployTmux(packages) {
  if (packages.length === 0) {
    console.log('ℹ️  No packages to deploy.');
    return;
  }

  const sessionName =
    process.env.AGLIT_DEPLOY_SESSION ||
    `aglit-deploy-${new Date().toISOString().replace(/[:.]/g, '-')}`;

  console.log(
    `${colors.bright}🚀 Launching tmux session "${sessionName}" with ${packages.length} pane(s)...${colors.reset}`
  );

  const firstCmd = buildDeployCommand(packages[0].name);
  execSync(`tmux new-session -d -s ${sessionName} -n deploy "${firstCmd}"`);

  packages.slice(1).forEach((pkg, index) => {
    const splitArg = index % 2 === 0 ? '-v' : '-h';
    execSync(`tmux split-window ${splitArg} -t ${sessionName}:0`);
    execSync(`tmux select-layout -t ${sessionName}:0 tiled`);
    const paneTarget = `${sessionName}:0.${index + 1}`;
    const cmd = buildDeployCommand(pkg.name);
    execSync(`tmux send-keys -t ${paneTarget} "${cmd}" C-m`);
  });

  execSync(`tmux select-layout -t ${sessionName}:0 tiled`);
  execSync(`tmux set-option -t ${sessionName}:0 remain-on-exit on`);

  console.log(
    `${colors.green}✔️  Deploys started in tmux. Attach with:${colors.reset} tmux attach -t ${sessionName}`
  );

  const shouldAutoAttach =
    !process.env.TMUX &&
    process.stdout.isTTY &&
    process.env.AGLIT_DEPLOY_ATTACH !== '0';

  if (shouldAutoAttach) {
    try {
      console.log(`${colors.bright}📺 Attaching to ${sessionName} (Ctrl+B then D to detach)...${colors.reset}`);
      execSync(`tmux attach -t ${sessionName}`, { stdio: 'inherit' });
    } catch (error) {
      console.error(`${colors.red}⚠️  Failed to auto-attach to tmux session: ${error.message}${colors.reset}`);
    }
  }
}

function runDeployParallel(packageName, label, color) {
  return new Promise((resolve, reject) => {
    console.log(`${color}[${label}]${colors.reset} 🚀 Starting deployment...`);

    const child = spawn('pnpm', ['--filter', packageName, 'run', 'deploy'], {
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
    loadRootEnv();
    const onlyFilters = parseEnvList(process.env.AGLIT_DEPLOY_ONLY);
    const excludeFilters = parseEnvList(process.env.AGLIT_DEPLOY_EXCLUDE);
    const includeMobileOnWindows = process.env.AGLIT_DEPLOY_INCLUDE_MOBILE === '1';

    let deployable = findDeployablePackages();

    if (onlyFilters.length > 0) {
      deployable = deployable.filter(pkg => matchesPackageFilter(pkg, onlyFilters));
    }

    if (excludeFilters.length > 0) {
      deployable = deployable.filter(pkg => !matchesPackageFilter(pkg, excludeFilters));
    }

    if (process.platform === 'win32' && !includeMobileOnWindows) {
      deployable = deployable.filter(pkg => pkg.name !== '@aglit-ai/mobile-app');
    }
    if (deployable.length === 0) {
      console.log('ℹ️  No workspaces with a "deploy" script were found.');
      return;
    }

    console.log(`${colors.bright}🚀 Starting parallel deployment for ${deployable.length} packages...${colors.reset}\n`);

    if (tmuxAvailable() && process.env.AGLIT_DEPLOY_TMUX !== '0') {
      runDeployTmux(deployable);
      return;
    }

    // Fallback: run in-process parallel if tmux is not available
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
