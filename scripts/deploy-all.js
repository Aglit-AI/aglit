#!/usr/bin/env node

const fs = require('fs');
const path = require('path');
const { spawn } = require('child_process');

const root = path.resolve(__dirname, '..');
const packagesDir = path.join(root, 'packages');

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
        deployable.push(pkg.name || dir);
      }
    } catch (error) {
      console.error(`⚠️  Failed to read package.json for ${dir}:`, error.message);
    }
  });

  return deployable;
}

function runDeploy(packageName) {
  return new Promise((resolve, reject) => {
    console.log(`🚀 Deploying workspace: ${packageName}`);
    const child = spawn('npm', ['run', 'deploy', '--workspace', packageName], {
      cwd: root,
      stdio: 'inherit',
      shell: true
    });

    child.on('close', code => {
      if (code === 0) {
        console.log(`✅ Deployment succeeded for ${packageName}`);
        resolve();
      } else {
        reject(new Error(`Deployment failed for ${packageName} (exit code ${code})`));
      }
    });

    child.on('error', err => {
      reject(err);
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

    for (const pkg of deployable) {
      await runDeploy(pkg);
    }

    console.log('🎉 All deployments completed successfully.');
  } catch (error) {
    console.error('❌ Deployment process failed:', error.message);
    process.exit(1);
  }
})();
