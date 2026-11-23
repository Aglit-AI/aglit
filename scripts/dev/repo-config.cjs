'use strict';
// Project integration settings: which branch agents integrate on, which branch
// it merges into, and which checks a merge must pass. Committed as
// `.aglit/repo.yaml`; read from a commit, never from the working tree, so
// uncommitted edits cannot change them. Checks are read from the merge's base
// commit, so a range can never weaken the checks it is merged under.
//
//   branches:
//     base: master            # default: master on origin, else the remote's default branch
//     integration: dev-swarm  # default; created from the base on first sync
//   checks:                   # default: [merge-guards, package-type-checks]
//     - builtin: merge-guards          # scripts/dev/merge-guards.cjs (Git objects only)
//     - builtin: package-type-checks   # each type-check step of changed and dependent packages
//     - name: smoke
//       run: node scripts/dev/smoke.cjs
//       in: root                       # or: changed-packages (runs in each)
//       compare_with_base: true        # block only on diagnostics the merge adds
//       timeout_minutes: 20
//
// `.aglit/dev-swarm.json` ({baseBranch, integrationBranch}) is still read when
// repo.yaml has no branches. Policy: docs/agent-guidance/shared-checkout-concurrency.md
const { spawnSync } = require('node:child_process');

const BUILTINS = ['merge-guards', 'package-type-checks'];
const DEFAULT_CHECKS = BUILTINS.map(builtin => ({ builtin, name: builtin }));
const branchName = value => typeof value === 'string' && /^[A-Za-z0-9._/-]{1,255}$/.test(value) && !value.startsWith('-') && !value.includes('..') && !value.endsWith('/');

function show(source, commit, file) {
  const result = spawnSync('git', ['-C', source, 'show', `${commit}:${file}`], { encoding: 'utf8', maxBuffer: 1024 * 1024, windowsHide: true,
    env: { ...process.env, GIT_OPTIONAL_LOCKS: '0' } });
  return result.status === 0 ? result.stdout : null;
}

class RepoConfigError extends Error {}

function parseChecks(value) {
  if (value === undefined) return DEFAULT_CHECKS;
  if (!Array.isArray(value) || value.length > 20) throw new RepoConfigError('checks must be a list of at most 20 entries');
  const names = new Set();
  return value.map((entry, index) => {
    if (!entry || typeof entry !== 'object' || Array.isArray(entry)) throw new RepoConfigError(`checks[${index}] must be a mapping`);
    const unknown = Object.keys(entry).filter(key => !['builtin', 'name', 'run', 'in', 'compare_with_base', 'timeout_minutes'].includes(key));
    if (unknown.length) throw new RepoConfigError(`checks[${index}] has unknown keys: ${unknown.join(', ')}`);
    let check;
    if (entry.builtin !== undefined) {
      if (!BUILTINS.includes(entry.builtin) || entry.run !== undefined) throw new RepoConfigError(`checks[${index}].builtin must be one of ${BUILTINS.join(', ')}`);
      check = { builtin: entry.builtin, name: typeof entry.name === 'string' && entry.name.trim() ? entry.name.trim() : entry.builtin };
    } else {
      if (typeof entry.run !== 'string' || !entry.run.trim() || entry.run.length > 2000 || /[\0\r\n]/.test(entry.run)) throw new RepoConfigError(`checks[${index}].run must be a one-line command`);
      if (entry.in !== undefined && !['root', 'changed-packages'].includes(entry.in)) throw new RepoConfigError(`checks[${index}].in must be root or changed-packages`);
      const timeout = entry.timeout_minutes ?? 20;
      if (!Number.isFinite(timeout) || timeout <= 0 || timeout > 120) throw new RepoConfigError(`checks[${index}].timeout_minutes must be between 1 and 120`);
      check = { name: typeof entry.name === 'string' && entry.name.trim() ? entry.name.trim().slice(0, 80) : entry.run.trim().slice(0, 80), run: entry.run.trim(),
        in: entry.in ?? 'root', compareWithBase: entry.compare_with_base === true, timeoutMs: Math.round(timeout * 60_000) };
    }
    if (names.has(check.name)) throw new RepoConfigError(`checks[${index}] repeats the name ${check.name}`);
    names.add(check.name);
    return check;
  });
}

// Settings committed in `commit` (a commit id or ref). Missing file: defaults.
function readRepoConfig(source, commit = 'HEAD') {
  const text = show(source, commit, '.aglit/repo.yaml');
  let config = {};
  if (text !== null) {
    try { config = require('yaml').parse(text, { maxAliasCount: 0 }) ?? {}; } catch (error) { throw new RepoConfigError(`.aglit/repo.yaml is not valid YAML: ${error.message.split('\n')[0]}`); }
    if (typeof config !== 'object' || Array.isArray(config)) throw new RepoConfigError('.aglit/repo.yaml must be a mapping');
    const unknown = Object.keys(config).filter(key => !['branches', 'checks'].includes(key));
    if (unknown.length) throw new RepoConfigError(`.aglit/repo.yaml has unknown keys: ${unknown.join(', ')}`);
  }
  let branches = config.branches ?? {};
  if (typeof branches !== 'object' || Array.isArray(branches)) throw new RepoConfigError('branches must be a mapping');
  if (branches.base === undefined && branches.integration === undefined) {
    const legacy = show(source, commit, '.aglit/dev-swarm.json');
    if (legacy !== null) {
      try { const parsed = JSON.parse(legacy); branches = { base: parsed.baseBranch, integration: parsed.integrationBranch }; }
      catch { throw new RepoConfigError('.aglit/dev-swarm.json is not valid JSON'); }
    }
  }
  const integration = branches.integration ?? 'dev-swarm';
  const base = branches.base;
  for (const [key, value] of [['integration', integration], ['base', base]]) {
    if (value !== undefined && !branchName(value)) throw new RepoConfigError(`branches.${key} must be a branch name`);
  }
  if (base === integration) throw new RepoConfigError('branches.base and branches.integration must differ');
  return { file: text !== null ? '.aglit/repo.yaml' : null, base, integration, checks: parseChecks(config.checks) };
}

module.exports = { readRepoConfig, RepoConfigError, DEFAULT_CHECKS, BUILTINS };
