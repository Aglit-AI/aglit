#!/usr/bin/env node
const fs = require('fs');
const path = require('path');
const { spawnSync } = require('child_process');

const root = path.join(__dirname, '..');
const sourceRoot = path.join(root, 'go', 'generated');
const desktopSrc = path.join(sourceRoot, 'desktop');
const toolsSrc = path.join(sourceRoot, 'tools');

const repoUrl = process.env.GO_SDK_REPO_URL || 'git@github.com:Aglit-AI/sdk-go.git';
const stagingDir =
  process.env.GO_SDK_STAGING_DIR || path.join(root, 'go', '.sdk-go-staging');
const shouldPush = process.env.GO_SDK_PUSH === '1';
const shouldClone = shouldPush || process.env.GO_SDK_CLONE === '1';

function run(cmd, args, opts = {}) {
  const res = spawnSync(cmd, args, { stdio: 'inherit', ...opts });
  return res.status ?? 1;
}

function ensureDir(dirPath) {
  if (!fs.existsSync(dirPath)) {
    fs.mkdirSync(dirPath, { recursive: true });
  }
}

function copyDir(src, dest) {
  ensureDir(dest);
  for (const entry of fs.readdirSync(src, { withFileTypes: true })) {
    const srcPath = path.join(src, entry.name);
    const destPath = path.join(dest, entry.name);
    if (entry.isDirectory()) {
      copyDir(srcPath, destPath);
    } else {
      fs.copyFileSync(srcPath, destPath);
    }
  }
}

function updateGoMod(targetDir, modulePath) {
  const modPath = path.join(targetDir, 'go.mod');
  if (!fs.existsSync(modPath)) {
    fs.writeFileSync(modPath, `module ${modulePath}\n\ngo 1.23\n`);
    return;
  }
  const raw = fs.readFileSync(modPath, 'utf8');
  const updated = raw.replace(/^module\s+\S+/m, `module ${modulePath}`);
  fs.writeFileSync(modPath, updated);
}

function replacePlaceholders(targetDir) {
  const files = ['README.md', 'docs/README.md', 'git_push.sh'];
  files.forEach(file => {
    const filePath = path.join(targetDir, file);
    if (!fs.existsSync(filePath)) return;
    const raw = fs.readFileSync(filePath, 'utf8');
    const updated = raw.replace(/GIT_USER_ID\/GIT_REPO_ID/g, 'Aglit-AI/sdk-go');
    fs.writeFileSync(filePath, updated);
  });
}

function writeRootReadme() {
  const content = `# Aglit AI Go SDK

Generated Go clients for the Aglit AI desktop API and tool runtime.

## Modules

- \`github.com/Aglit-AI/sdk-go/desktop\` - Desktop REST API
- \`github.com/Aglit-AI/sdk-go/tools\` - Tool execution + builder API

## Install

\`\`\`bash
go get github.com/Aglit-AI/sdk-go/desktop@latest
go get github.com/Aglit-AI/sdk-go/tools@latest
\`\`\`
`;
  fs.writeFileSync(path.join(stagingDir, 'README.md'), content);
}

function prepareStagingDir() {
  if (shouldClone) {
    if (fs.existsSync(stagingDir)) {
      fs.rmSync(stagingDir, { recursive: true, force: true });
    }
    const status = run('git', ['clone', repoUrl, stagingDir]);
    if (status !== 0) {
      process.exit(status);
    }
    const entries = fs.readdirSync(stagingDir);
    for (const entry of entries) {
      if (entry === '.git') continue;
      fs.rmSync(path.join(stagingDir, entry), { recursive: true, force: true });
    }
    return;
  }

  if (fs.existsSync(stagingDir)) {
    fs.rmSync(stagingDir, { recursive: true, force: true });
  }
  ensureDir(stagingDir);
}

function main() {
  if (!fs.existsSync(desktopSrc) || !fs.existsSync(toolsSrc)) {
    console.error('[publish-go] Generated Go clients not found. Run generate first.');
    process.exit(1);
  }

  prepareStagingDir();

  copyDir(desktopSrc, path.join(stagingDir, 'desktop'));
  copyDir(toolsSrc, path.join(stagingDir, 'tools'));
  writeRootReadme();

  updateGoMod(path.join(stagingDir, 'desktop'), 'github.com/Aglit-AI/sdk-go/desktop');
  updateGoMod(path.join(stagingDir, 'tools'), 'github.com/Aglit-AI/sdk-go/tools');
  replacePlaceholders(path.join(stagingDir, 'desktop'));
  replacePlaceholders(path.join(stagingDir, 'tools'));

  if (shouldPush) {
    const status = run('git', ['add', '-A'], { cwd: stagingDir });
    if (status !== 0) process.exit(status);
    const commitStatus = run('git', ['commit', '-m', 'sync go sdk'], { cwd: stagingDir });
    if (commitStatus !== 0) process.exit(commitStatus);
    const pushStatus = run('git', ['push', 'origin', 'main'], { cwd: stagingDir });
    if (pushStatus !== 0) process.exit(pushStatus);
  }

  console.log(`[publish-go] Staged Go SDK at ${stagingDir}`);
  if (!shouldPush) {
    console.log('[publish-go] To push: set GO_SDK_PUSH=1 (requires git credentials).');
  }
}

main();
