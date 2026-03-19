#!/usr/bin/env node

const fs = require('node:fs');
const path = require('node:path');
const { spawnSync } = require('node:child_process');

const repoRoot = path.resolve(__dirname, '..', '..');
const DEFAULT_REPO =
  process.env.AGLIT_ACTION_TOOLS_RELEASE_REPO || 'Aglit-AI/aglit-default-workspace-release';

type Args = {
  repo: string;
  tag: string;
  artifactsDir: string;
  draft: boolean;
  prerelease: boolean;
  clobber: boolean;
  title?: string;
  notes?: string;
};

const parseArgs = (): Args => {
  const args = process.argv.slice(2);
  const out: Args = {
    repo: DEFAULT_REPO,
    tag: '',
    artifactsDir: path.join(repoRoot, 'artifacts', 'action-tools-release'),
    draft: true,
    prerelease: false,
    clobber: true,
  };

  for (let i = 0; i < args.length; i += 1) {
    const token = args[i];
    if (token === '--repo' && args[i + 1]) {
      out.repo = args[i + 1];
      i += 1;
      continue;
    }
    if (token === '--tag' && args[i + 1]) {
      out.tag = args[i + 1];
      i += 1;
      continue;
    }
    if (token === '--artifacts-dir' && args[i + 1]) {
      out.artifactsDir = args[i + 1];
      i += 1;
      continue;
    }
    if (token === '--title' && args[i + 1]) {
      out.title = args[i + 1];
      i += 1;
      continue;
    }
    if (token === '--notes' && args[i + 1]) {
      out.notes = args[i + 1];
      i += 1;
      continue;
    }
    if (token === '--no-draft') {
      out.draft = false;
      continue;
    }
    if (token === '--prerelease') {
      out.prerelease = true;
      continue;
    }
    if (token === '--no-clobber') {
      out.clobber = false;
      continue;
    }
    if (token === '--help' || token === '-h') {
      console.log(`Usage:
  node scripts/tools/publish-action-tools-release.ts --tag <tag> [options]

Options:
  --repo <owner/repo>          Release repo (default: ${DEFAULT_REPO})
  --artifacts-dir <path>       Directory containing release assets
  --title <title>              Release title (default: tag)
  --notes <text>               Release notes text
  --no-draft                   Publish as non-draft release
  --prerelease                 Mark release as prerelease
  --no-clobber                 Do not overwrite existing assets
`);
      process.exit(0);
    }
  }

  if (!out.tag.trim()) {
    throw new Error('Missing required --tag argument');
  }

  out.artifactsDir = path.resolve(repoRoot, out.artifactsDir);
  return out;
};

const runGh = (args: string[], options: { quiet?: boolean } = {}): { ok: boolean; stdout: string } => {
  const result = spawnSync('gh', args, {
    stdio: options.quiet ? ['ignore', 'pipe', 'pipe'] : ['ignore', 'inherit', 'inherit'],
    encoding: 'utf8',
  });

  return {
    ok: result.status === 0,
    stdout: result.stdout || '',
  };
};

const listFiles = (rootDir: string): string[] => {
  if (!fs.existsSync(rootDir)) {
    return [];
  }
  return fs
    .readdirSync(rootDir)
    .map((entry: string) => path.join(rootDir, entry))
    .filter((entryPath: string) => fs.statSync(entryPath).isFile());
};

const ensureRelease = (args: Args): void => {
  const existing = runGh(['release', 'view', args.tag, '--repo', args.repo], { quiet: true });
  if (existing.ok) {
    if (!args.draft) {
      const editArgs = ['release', 'edit', args.tag, '--repo', args.repo, '--draft=false'];
      if (args.prerelease) {
        editArgs.push('--prerelease');
      }
      if (args.title) {
        editArgs.push('--title', args.title);
      }
      if (args.notes) {
        editArgs.push('--notes', args.notes);
      }
      const edited = runGh(editArgs);
      if (!edited.ok) {
        throw new Error(`Failed to update release ${args.tag} in ${args.repo}.`);
      }
    }
    return;
  }

  const createArgs = [
    'release',
    'create',
    args.tag,
    '--repo',
    args.repo,
    '--title',
    args.title || args.tag,
  ];

  if (args.draft) {
    createArgs.push('--draft');
  }
  if (args.prerelease) {
    createArgs.push('--prerelease');
  }
  if (args.notes) {
    createArgs.push('--notes', args.notes);
  }

  const created = runGh(createArgs);
  if (!created.ok) {
    throw new Error(`Failed to create release ${args.tag} in ${args.repo}.`);
  }
};

const uploadAssets = (args: Args, files: string[]): void => {
  if (files.length === 0) {
    throw new Error(`No files found in artifacts dir: ${args.artifactsDir}`);
  }

  for (const filePath of files) {
    const uploadArgs = ['release', 'upload', args.tag, filePath, '--repo', args.repo];
    if (args.clobber) {
      uploadArgs.push('--clobber');
    }

    const uploaded = runGh(uploadArgs);
    if (!uploaded.ok) {
      throw new Error(`Failed to upload asset ${path.basename(filePath)}.`);
    }
    console.log(`[action-tools-release] Uploaded ${path.basename(filePath)}`);
  }
};

const main = (): void => {
  const args = parseArgs();
  ensureRelease(args);
  const files = listFiles(args.artifactsDir);
  uploadAssets(args, files);
  console.log(`[action-tools-release] Release ${args.tag} updated in ${args.repo}.`);
};

main();
