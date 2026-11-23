#!/usr/bin/env node
'use strict';

const { spawnSync } = require('node:child_process');
const { join } = require('node:path');
const { createGit, repoRoot } = require('./git-shared-checkout.cjs');
const { readRepoConfig } = require('./repo-config.cjs');
const { mergeIntoBase } = require('./merge-into-base.cjs');

function invoke(root, script, args) {
  const result = spawnSync(process.execPath, [join(__dirname, script), ...args], { cwd: root, stdio: 'inherit' });
  if (result.error) throw result.error;
  return result.status ?? 1;
}

function main(args) {
  const [action, sha] = args;
  const usage = 'Usage: node scripts/dev/repo.cjs status | check <sha> | merge <sha>';
  if (action === '--help' && args.length === 1) { console.log(usage); return 0; }
  const rangeAction = action === 'check' || action === 'merge';
  if (!(action === 'status' && args.length === 1) && !(rangeAction && args.length === 2 && /^[a-f0-9]{7,64}$/i.test(sha))) {
    console.error(usage);
    return 2;
  }

  const root = repoRoot();
  const git = createGit(root, { GIT_OPTIONAL_LOCKS: '0' });
  const lookup = args => git.run(args, { allowFail: true }).stdout.trim();
  const tip = branch => lookup(['rev-parse', '--verify', '--quiet', `refs/remotes/origin/${branch}^{commit}`]) || null;
  const config = readRepoConfig(root);
  const integration = config.integration;
  const base = config.base ?? (tip('master') ? 'master' : lookup(['symbolic-ref', '--short', 'refs/remotes/origin/HEAD']).replace(/^origin\//, ''));
  if (!base || base === integration) throw Error('Set distinct branches.base and branches.integration in .aglit/repo.yaml.');

  if (action === 'status') {
    console.log(JSON.stringify({ branch: git.text(['branch', '--show-current']) || null, head: git.text(['rev-parse', 'HEAD']),
      base, base_tip: tip(base), integration, integration_tip: tip(integration) }, null, 2));
    return 0;
  }
  if (action === 'merge') return invoke(root, 'merge-into-base.cjs', ['--base', base, '--integration', integration, '--through', sha]);

  const result = mergeIntoBase({ root, base, integration, through: sha, dryRun: true });
  if (result.conflicts.length) {
    console.error(`FAIL merge conflicts:\n  ${result.conflicts.join('\n  ')}`);
    return 2;
  }
  if (result.commit === result.base_tip) {
    console.log(`${base} already contains ${result.through.slice(0, 10)}.`);
    return 0;
  }
  return invoke(root, 'verify-merge-tree.cjs', ['--wait', '--base', result.base_tip, '--commit', result.commit]);
}

try { process.exitCode = main(process.argv.slice(2)); }
catch (error) { console.error(`repo: ${error.message}`); process.exitCode = 1; }
