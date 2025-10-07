#!/usr/bin/env node

/**
 * Install the built Aglit CLI into the user's ~/.aglit-ai directory
 * so it can be referenced from any working directory.
 */

const fs = require('fs');
const os = require('os');
const path = require('path');

const shouldSkipInstall = () => {
  if (process.env.AGLIT_CLI_SKIP_INSTALL && process.env.AGLIT_CLI_SKIP_INSTALL !== '0') {
    return true;
  }
  if (process.env.CI && process.env.CI !== '0' && process.env.CI !== 'false') {
    return true;
  }
  return false;
};

function findWorkspaceRoot(startDir) {
  let currentDir = startDir;
  while (currentDir && currentDir !== path.dirname(currentDir)) {
    try {
      const hasPackages = fs.existsSync(path.join(currentDir, 'packages'));
      const packageJsonPath = path.join(currentDir, 'package.json');
      const hasPackageJson = fs.existsSync(packageJsonPath);
      if (hasPackages && hasPackageJson) {
        const pkg = JSON.parse(fs.readFileSync(packageJsonPath, 'utf8'));
        const workspaces = pkg.workspaces;
        if (Array.isArray(workspaces) || (workspaces && typeof workspaces === 'object')) {
          return currentDir;
        }
      }
    } catch (error) {
      // ignore and keep walking up
    }
    currentDir = path.dirname(currentDir);
  }
  return null;
}

function copyRecursive(src, dest) {
  fs.cpSync(src, dest, { recursive: true, force: true });
}

try {
  if (shouldSkipInstall()) {
    console.log('[aglit-cli] Skipping install script (CI or skip flag detected).');
    process.exit(0);
  }

  const cliRoot = path.resolve(__dirname, '..');
  const workspaceRoot = findWorkspaceRoot(cliRoot) || path.resolve(cliRoot, '..', '..');

  const homeDir = os.homedir();
  const installRoot = path.join(homeDir, '.aglit-ai');
  const cliTarget = path.join(installRoot, 'cli');
  const binTarget = path.join(installRoot, 'bin');

  fs.mkdirSync(cliTarget, { recursive: true });
  fs.mkdirSync(binTarget, { recursive: true });

  // Copy dist output and bin entry point
  copyRecursive(path.join(cliRoot, 'dist'), path.join(cliTarget, 'dist'));
  copyRecursive(path.join(cliRoot, 'bin'), path.join(cliTarget, 'bin'));
  fs.copyFileSync(path.join(cliRoot, 'package.json'), path.join(cliTarget, 'package.json'));

  // Write shim so `~/.aglit-ai/bin/aglit` is executable
  const shimPath = path.join(binTarget, 'aglit');
  const shimContent = `#!/usr/bin/env node\nrequire('../cli/bin/aglit.js');\n`;
  fs.writeFileSync(shimPath, shimContent, { mode: 0o755 });

  // Write config pointing to the current workspace root
  const configPath = path.join(installRoot, 'config.json');
  const pkg = JSON.parse(fs.readFileSync(path.join(cliRoot, 'package.json'), 'utf8'));
  const config = {
    version: pkg.version,
    workspacePath: workspaceRoot,
    updatedAt: new Date().toISOString(),
  };
  fs.writeFileSync(configPath, JSON.stringify(config, null, 2));

  // On POSIX systems, create ~/.local/bin/aglit symlink automatically
  let symlinkCreated = false;
  if (process.platform !== 'win32') {
    const userBinDir = path.join(homeDir, '.local', 'bin');
    const desiredLink = path.join(userBinDir, 'aglit');
    try {
      fs.mkdirSync(userBinDir, { recursive: true });
      const linkTarget = shimPath;
      let shouldCreate = true;

      if (fs.existsSync(desiredLink)) {
        try {
          const stats = fs.lstatSync(desiredLink);
          if (stats.isSymbolicLink()) {
            const currentTarget = fs.readlinkSync(desiredLink);
            if (path.resolve(path.dirname(desiredLink), currentTarget) === linkTarget) {
              shouldCreate = false;
            } else {
              fs.unlinkSync(desiredLink);
            }
          } else {
            fs.unlinkSync(desiredLink);
          }
        } catch (linkError) {
          console.warn(`⚠️  Unable to inspect existing ~/.local/bin/aglit: ${linkError.message}`);
          fs.unlinkSync(desiredLink);
        }
      }

      if (shouldCreate) {
        fs.symlinkSync(linkTarget, desiredLink);
        console.log(`🔗 Linked ${desiredLink} → ${linkTarget}`);
        symlinkCreated = true;
      }
    } catch (linkSetupError) {
      console.warn(`⚠️  Failed to create ~/.local/bin/aglit symlink automatically: ${linkSetupError.message}`);
      console.log(`➡️  Add ${binTarget} to your PATH or create a symlink manually to use 'aglit' globally.`);
    }
  } else {
    console.log(`➡️  Add ${binTarget} to your PATH or create a shim to use 'aglit' globally.`);
  }

  console.log(`✅ Installed aglit CLI to ${cliTarget}`);
  if (!symlinkCreated && process.platform !== 'win32') {
    console.log(`➡️  Add ${binTarget} to your PATH or create a symlink manually to use 'aglit' globally.`);
  }
} catch (error) {
  console.error('❌ Failed to install aglit CLI to ~/.aglit-ai:', error);
  process.exit(1);
}
