#!/usr/bin/env node
'use strict';
// Merge the integration branch, through a chosen commit, into the base branch
// on the remote. Built in a temporary index on the fetched tips; the checkout's
// branch, index and files are never touched, and no published commit is
// rewritten. The push is non-forced: if the base moved, it rebuilds and retries.
//
//   node scripts/dev/merge-into-base.cjs --base master --integration dev-swarm [--through <commit>] [--dry-run] [--no-check]
// Before pushing, the CLI builds the exact merged tree on its own
// (verify-merge-tree.cjs); --no-check skips that.
// The project Review tab's "Merge into <base>" uses mergeIntoBase().
// Policy: docs/agent-guidance/shared-checkout-concurrency.md
const { createGit, repoRoot } = require('./git-shared-checkout.cjs');

const branchName = value => typeof value === 'string' && /^[A-Za-z0-9._/-]{1,255}$/.test(value) && !value.startsWith('-') && !value.includes('..');

// fetch/push false: the caller fetched the remote-tracking refs and publishes
// `commit` itself (the desktop app does network steps asynchronously).
function mergeIntoBase({ root, base, integration, through, remote = 'origin', dryRun = false, hooks = true, attempts = 3, fetch = true, push: publish = true }) {
  if (!branchName(base) || !branchName(integration) || base === integration) throw Error('Distinct base and integration branch names are required');
  const git = createGit(root, {}, { hooks });
  const baseRef = `refs/remotes/${remote}/${base}`, integrationRef = `refs/remotes/${remote}/${integration}`;
  for (let attempt = 1; attempt <= attempts; attempt++) {
    if (fetch) git.run(['fetch', '-q', remote, `+refs/heads/${base}:${baseRef}`, `+refs/heads/${integration}:${integrationRef}`]);
    const baseTip = git.text(['rev-parse', baseRef]);
    const integrationTip = git.text(['rev-parse', integrationRef]);
    const selected = git.text(['rev-parse', '--verify', `${through || integrationTip}^{commit}`]);
    if (git.run(['merge-base', '--is-ancestor', selected, integrationTip], { allowFail: true }).status !== 0) {
      throw Error(`${selected.slice(0, 10)} is not published on ${remote}/${integration}`);
    }
    const result = { base, integration, base_tip: baseTip, through: selected, commit: baseTip, commits: 0, fast_forward: false, pushed: false, conflicts: [] };
    if (git.run(['merge-base', '--is-ancestor', selected, baseTip], { allowFail: true }).status === 0) return result;
    const subjects = git.text(['log', '--no-merges', '--format=%h %s', `${baseTip}..${selected}`]).split('\n').filter(Boolean);
    result.commits = subjects.length;
    if (git.run(['merge-base', '--is-ancestor', baseTip, selected], { allowFail: true }).status === 0) {
      result.commit = selected;
      result.fast_forward = true;
    } else {
      const merged = git.run(['merge-tree', '--write-tree', '--name-only', '--no-messages', baseTip, selected], { allowFail: true });
      const lines = String(merged.stdout).trim().split('\n');
      if (merged.status === 1) return { ...result, conflicts: [...new Set(lines.slice(1).filter(Boolean))] };
      if (merged.status !== 0) throw Error(`git merge-tree failed: ${String(merged.stderr).trim()}`);
      const message = [`Merge ${integration} through ${selected.slice(0, 10)} into ${base}`, '',
        `${subjects.length} commit(s):`, ...subjects.slice(0, 60).map(line => `- ${line}`),
        ...(subjects.length > 60 ? [`- … and ${subjects.length - 60} more`] : [])].join('\n');
      require('./scan-git-content.cjs').scanTree(root, baseTip, lines[0], message);
      result.commit = git.text(['commit-tree', lines[0], '-p', baseTip, '-p', selected], { input: message });
    }
    if (dryRun || !publish) return result;
    require('./scan-git-content.cjs').scanRange(root, result.commit, baseTip);
    const push = git.run(['push', '-q', remote, `${result.commit}:refs/heads/${base}`], { allowFail: true });
    if (push.status === 0) {
      git.run(['update-ref', baseRef, result.commit, baseTip], { allowFail: true });
      require('./advance-published-paths.cjs').advancePublishedPaths({ root, commit: result.commit, branch: base, integrationBranch: integration, hooks });
      return { ...result, pushed: true };
    }
    if (attempt === attempts) throw Error(`Push to ${base} was refused: ${String(push.stderr).trim().split('\n').pop()}`);
  }
  throw Error('Merge was not published');
}

module.exports = { mergeIntoBase };

if (require.main === module) (async () => {
  try {
    const argv = process.argv.slice(2);
    const value = name => { const index = argv.indexOf(name); return index < 0 ? undefined : argv[index + 1]; };
    const options = { root: repoRoot(), base: value('--base') ?? 'master', integration: value('--integration') ?? 'dev-swarm',
      through: value('--through'), remote: value('--remote') ?? 'origin', dryRun: argv.includes('--dry-run') };
    const check = !options.dryRun && !argv.includes('--no-check');
    let result = mergeIntoBase({ ...options, push: !check });
    if (check && !result.conflicts.length && result.commits) {
      const { runVerification } = require('./verify-merge-tree.cjs');
      console.log(`Checking that ${result.base} plus ${result.integration} through ${result.through.slice(0, 10)} builds on its own…`);
      const verified = await runVerification({ source: options.root, base: result.base_tip, commit: result.commit });
      for (const item of verified.checks) console.log(`${item.ok ? 'ok  ' : 'FAIL'} ${item.name} (${Math.round(item.ms / 1000)}s)${item.ok ? '' : '\n' + item.output}`);
      if (!verified.ok) throw Error(`not merged: the merged tree does not build on its own`);
      const git = createGit(options.root, {}, { hooks: true });
      require('./scan-git-content.cjs').scanRange(options.root, result.commit, result.base_tip);
      const push = git.run(['push', '-q', options.remote, `${result.commit}:refs/heads/${result.base}`], { allowFail: true });
      if (push.status !== 0) throw Error(`push to ${result.base} was refused (it may have moved); run again: ${String(push.stderr).trim().split('\n').pop()}`);
      git.run(['update-ref', `refs/remotes/${options.remote}/${result.base}`, result.commit, result.base_tip], { allowFail: true });
      require('./advance-published-paths.cjs').advancePublishedPaths({ root: options.root, commit: result.commit, branch: result.base,
        integrationBranch: result.integration });
      result = { ...result, pushed: true };
    }
    if (result.conflicts.length) {
      console.error(`${result.integration} through ${result.through.slice(0, 10)} conflicts with ${result.base}:\n  ${result.conflicts.join('\n  ')}`);
      process.exitCode = 2;
    } else if (!result.commits) console.log(`${result.base} already contains ${result.through.slice(0, 10)}.`);
    else console.log(`${result.pushed ? 'Pushed' : 'Would push'} ${result.commit.slice(0, 10)} to ${result.base} (${result.commits} commit(s)${result.fast_forward ? ', fast-forward' : ''}).`);
  } catch (error) {
    console.error(`merge-into-base: ${error.message}`);
    process.exit(1);
  }
})();
