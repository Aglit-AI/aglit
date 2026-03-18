#!/usr/bin/env node

const { spawnSync } = require('node:child_process');

const DEFAULT_OWNER = process.env.AGLIT_ACTION_TOOLS_RELEASE_OWNER || 'Aglit-AI';
const DEFAULT_REPOS = [
  'desktop-app-release-action-tools',
  'desktop-app-release-web-tools',
  'desktop-app-release-app-tools',
  'desktop-app-release-device-tools',
];

type Args = {
  owner: string;
  visibility: 'public' | 'private';
  repos: string[];
};

const parseArgs = (): Args => {
  const args = process.argv.slice(2);
  const out: Args = {
    owner: DEFAULT_OWNER,
    visibility: 'private',
    repos: [...DEFAULT_REPOS],
  };

  for (let i = 0; i < args.length; i += 1) {
    const token = args[i];
    if ((token === '--owner' || token === '-o') && args[i + 1]) {
      out.owner = args[i + 1];
      i += 1;
      continue;
    }
    if ((token === '--visibility' || token === '-v') && args[i + 1]) {
      const value = args[i + 1].trim().toLowerCase();
      if (value === 'public' || value === 'private') {
        out.visibility = value;
      }
      i += 1;
      continue;
    }
    if (token === '--repos' && args[i + 1]) {
      out.repos = args[i + 1]
        .split(',')
        .map((entry: string) => entry.trim())
        .filter(Boolean);
      i += 1;
      continue;
    }
    if (token === '--help' || token === '-h') {
      console.log(`Usage:
  node scripts/tools/ensure-action-tools-release-repos.ts [options]

Options:
  --owner, -o <owner>              GitHub organization/user (default: ${DEFAULT_OWNER})
  --visibility, -v <private|public> Repo visibility (default: private)
  --repos <comma,separated,names>  Repo names (default action-tools release repos)
`);
      process.exit(0);
    }
  }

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

const ensureRepo = (owner: string, repoName: string, visibility: 'public' | 'private'): void => {
  const slug = `${owner}/${repoName}`;
  const view = runGh(['repo', 'view', slug, '--json', 'name'], { quiet: true });
  if (view.ok) {
    console.log(`[action-tools-release] Repo exists: ${slug}`);
    return;
  }

  const description = `Release artifacts for ${repoName.replace(/-/g, ' ')}`;
  const create = runGh(
    [
      'repo',
      'create',
      slug,
      visibility === 'public' ? '--public' : '--private',
      '--disable-issues',
      '--disable-wiki',
      '--description',
      description,
    ],
    { quiet: false }
  );

  if (!create.ok) {
    throw new Error(`Failed to create repo ${slug}.`);
  }

  console.log(`[action-tools-release] Created repo: ${slug}`);
};

const main = (): void => {
  const args = parseArgs();
  for (const repoName of args.repos) {
    ensureRepo(args.owner, repoName, args.visibility);
  }
  console.log('[action-tools-release] Repo ensure complete.');
};

main();
