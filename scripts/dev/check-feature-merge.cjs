const { execFileSync } = require('node:child_process');
const { existsSync, mkdtempSync, rmSync } = require('node:fs');
const { devNull, tmpdir } = require('node:os');
const { join } = require('node:path');
const { readRepoConfig } = require('./repo-config.cjs');

const sha = /^[a-f0-9]{40}$/;
const gitEnv = Object.fromEntries(Object.entries(process.env).filter(([name]) => !name.startsWith('GIT_')));
Object.assign(gitEnv, { GIT_OPTIONAL_LOCKS: '0', GIT_NO_REPLACE_OBJECTS: '1', GIT_NO_LAZY_FETCH: '1', GIT_TERMINAL_PROMPT: '0' });

function requireCondition(condition, reason) {
  if (!condition) throw new Error(reason);
}

function runner(cwd, env) {
  return (args, input) => execFileSync('git', ['--literal-pathspecs', '-c', 'core.fsmonitor=false', ...args], {
    cwd, env, input, stdio: ['pipe', 'pipe', 'pipe'], timeout: 15000, maxBuffer: 8 * 1024 * 1024,
  });
}

const text = (git, ...args) => git(args).toString('utf8').trim();
const lines = value => value ? value.split('\n') : [];
const sameSet = (left, right) => left.length === right.length && new Set(left).size === left.length && left.every(item => right.includes(item));
const ancestor = (git, from, to) => {
  try { git(['merge-base', '--is-ancestor', from, to]); return true; }
  catch (failure) { if (failure.status === 1) return false; throw failure; }
};

function changes(git, parent, commit) {
  return git(['diff-tree', '--raw', '-r', '-z', '--no-commit-id', '--no-abbrev', '--no-renames', parent, commit]);
}

function describe(git, commit) {
  const [revision, ...parents] = text(git, 'rev-list', '--parents', '-n', '1', commit).split(' ');
  requireCondition(revision === commit && parents.length, `Cannot inspect the parents of ${commit}.`);
  const raw = changes(git, parents[0], commit);
  const paths = raw.toString('utf8').split('\0').slice(0, -1).filter((_, index) => index % 2 === 1);
  requireCondition(paths.every(path => !path.includes('\uFFFD')), `Unsupported file encoding in ${commit}.`);
  return { commit, parents, raw, paths };
}

function readFeature(git, request) {
  const range = lines(text(git, 'rev-list', '--topo-order', '--reverse', '--max-count=1001', `${request.base}..${request.head}`));
  requireCondition(range.length <= 1000, 'The complete candidate range is too large to verify.');
  const selected = [], excluded = [];
  for (const commit of range) {
    const entry = describe(git, commit);
    const body = text(git, 'show', '-s', '--format=%b', commit).replace(/\r\n/g, '\n');
    const headings = [...body.matchAll(/^(Guide: |## )([^\n]+)$/gm)];
    const keys = headings.map(match => match[2].split(' | ', 1)[0].trim());
    if (!keys.includes(request.key)) { excluded.push(entry); continue; }
    requireCondition(entry.parents.length === 1 && headings.length === 1 && headings[0][1] === 'Guide: ' && headings[0][2].includes(' | '), `Ambiguous feature ownership in ${commit}.`);
    const paths = [...body.slice(headings[0].index).matchAll(/^\* ([^\n]+)$/gm)].map(match => match[1].trim());
    requireCondition(entry.paths.length && sameSet(paths, entry.paths), `Guide paths do not match all changed paths in ${commit}.`);
    requireCondition(!entry.paths.some(path => path === '.aglit/repo.yaml' || path === '.aglit/dev-swarm.json'), `Branch or gate configuration changes are not selectable (${commit}).`);
    const dependencies = [...body.matchAll(/^Depends-on:[ \t]*(.*)$/gmi)].map(match => match[1].trim());
    requireCondition(dependencies.every(dependency => sha.test(dependency) && (selected.some(item => item.commit === dependency) || ancestor(git, dependency, request.base))), `Missing or out-of-order dependency in ${commit}.`);
    selected.push(entry);
  }
  requireCondition(sameSet(request.commits, selected.map(item => item.commit)), 'The pinned SHA set does not match the complete feature SHA set.');
  const paths = [...new Set(selected.flatMap(item => item.paths))];
  const overlap = excluded.find(item => item.paths.some(path => paths.some(selectedPath => path === selectedPath || path.startsWith(`${selectedPath}/`) || selectedPath.startsWith(`${path}/`))));
  requireCondition(!overlap, `Unrelated commit ${overlap?.commit} overlaps feature paths; separation is unsafe.`);
  return { selected, excluded: excluded.map(item => item.commit), paths };
}

function remoteTips(git, baseBranch, integrationBranch) {
  const refs = [`refs/heads/${baseBranch}`, `refs/heads/${integrationBranch}`];
  const heads = new Map(lines(text(git, 'ls-remote', '--exit-code', '--refs', 'origin', ...refs)).map(line => line.split('\t').reverse()));
  const [base, integration] = refs.map(ref => heads.get(ref));
  requireCondition(sha.test(base) && sha.test(integration), 'The configured origin branch tips are unavailable.');
  return { base, integration };
}

function alreadyIntegrated(git, request, base, selected, paths) {
  if (!ancestor(git, request.base, base)) return;
  const revisions = lines(text(git, 'rev-list', '--first-parent', '--reverse', '--max-count=1001', `${request.base}..${base}`));
  if (revisions.length > 1000) return;
  const matches = [];
  for (const revision of revisions) {
    const candidate = selected[matches.length];
    if (revision === candidate.commit || describe(git, revision).raw.equals(candidate.raw)) matches.push(revision);
    if (matches.length === selected.length) break;
  }
  const snapshot = commit => git(['ls-tree', '-r', '-z', commit, '--', ...paths]);
  if (matches.length === selected.length && snapshot(request.head).equals(snapshot(base))) return matches;
}

function simulate(git, request, selected) {
  const scratch = mkdtempSync(join(tmpdir(), 'aglit-feature-merge-'));
  try {
    const env = { ...gitEnv, GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: devNull };
    runner(scratch, env)(['init', '--bare', '--quiet', '--template=']);
    const isolated = runner(scratch, { ...env, GIT_INDEX_FILE: join(scratch, 'index'),
      GIT_ALTERNATE_OBJECT_DIRECTORIES: text(git, 'rev-parse', '--path-format=absolute', '--git-path', 'objects'),
      GIT_AUTHOR_NAME: 'Feature merge preflight', GIT_AUTHOR_EMAIL: 'preflight@invalid',
      GIT_COMMITTER_NAME: 'Feature merge preflight', GIT_COMMITTER_EMAIL: 'preflight@invalid',
    });
    text(isolated, 'read-tree', request.base);
    let candidate = request.base;
    const replayed = [];
    for (const entry of selected) {
      const patch = git(['diff-tree', '-r', '-p', '--binary', '--full-index', '--no-renames', '--no-ext-diff', '--no-textconv', entry.parents[0], entry.commit]);
      try { isolated(['apply', '--cached', '--binary', '--whitespace=nowarn'], patch); }
      catch { throw new Error(`Commit ${entry.commit} cannot be applied cleanly on the selected base.`); }
      const tree = text(isolated, 'write-tree');
      const next = text(isolated, 'commit-tree', tree, '-p', candidate, '-m', `Simulate ${entry.commit}`);
      requireCondition(changes(isolated, candidate, next).equals(entry.raw), `Commit ${entry.commit} does not preserve its exact preimage and result on the selected base.`);
      candidate = next;
      replayed.push(next);
    }
    let integrationTree;
    try { integrationTree = text(isolated, 'merge-tree', '--write-tree', request.head, candidate); }
    catch { throw new Error('Integration does not resynchronize cleanly, or merge-tree is unavailable.'); }
    requireCondition(integrationTree === text(git, 'rev-parse', `${request.head}^{tree}`), 'Resynchronizing would change the integration tree; other work is not proven untouched.');
    const integrationCandidate = text(isolated, 'commit-tree', integrationTree, '-p', request.head, '-p', candidate, '-m', 'Simulate integration resync');
    return { candidate, replayed, integrationTree, integrationCandidate, candidateTree: text(isolated, 'rev-parse', `${candidate}^{tree}`) };
  } finally {
    rmSync(scratch, { recursive: true, force: true });
  }
}

function check(request) {
  requireCondition(request && typeof request.key === 'string' && request.key.trim() === request.key && request.key.length &&
    sha.test(request.base) && sha.test(request.head) && Array.isArray(request.commits) && request.commits.length && request.commits.every(commit => sha.test(commit)), 'An exact feature key, base, head and commit SHA set are required.');
  const git = runner(process.cwd(), gitEnv);
  const root = text(git, 'rev-parse', '--show-toplevel');
  const assertClean = () => {
    requireCondition(!text(git, 'status', '--porcelain=v1', '--untracked-files=all', '--ignore-submodules=none'), 'The selected checkout has uncommitted changes.');
    const operations = ['MERGE_HEAD', 'CHERRY_PICK_HEAD', 'REVERT_HEAD', 'sequencer', 'rebase-apply', 'rebase-merge'];
    requireCondition(!operations.some(operation => existsSync(text(git, 'rev-parse', '--path-format=absolute', '--git-path', operation))), 'The selected checkout has an unfinished Git operation.');
  };
  assertClean();
  requireCondition(text(git, 'rev-parse', '--is-shallow-repository') === 'false', 'The full history is not available in this checkout.');
  const config = readRepoConfig(root);
  const base = config.base ?? (/\trefs\/heads\/master$/m.test(text(git, 'ls-remote', '--symref', 'origin', 'HEAD', 'refs/heads/master'))
    ? 'master' : /^ref: refs\/heads\/(\S+)\tHEAD$/m.exec(text(git, 'ls-remote', '--symref', 'origin', 'HEAD'))?.[1]);
  requireCondition(base === request.baseBranch && config.integration === request.integrationBranch && base !== config.integration, 'Configured branch names do not match the review.');
  const tips = remoteTips(git, base, config.integration);
  requireCondition(ancestor(git, request.base, request.head), 'The reviewed base is not in the candidate history; synchronize or refresh Review first.');
  const { selected, excluded, paths } = readFeature(git, request);
  const evidence = { reviewedBase: request.base, reviewedHead: request.head, base: tips.base, integration: tips.integration, selected: selected.map(item => item.commit), excluded, paths };
  const assertUnchanged = () => {
    assertClean();
    const current = remoteTips(git, base, config.integration);
    requireCondition(current.base === tips.base && current.integration === tips.integration, 'Branch tips changed during preflight; refresh Review.');
  };
  if (tips.base !== request.base) {
    const integratedAs = alreadyIntegrated(git, request, tips.base, selected, paths);
    requireCondition(integratedAs, 'The base advanced and the complete reviewed feature is not proven already integrated; refresh Review.');
    assertUnchanged();
    return { outcome: 'already_integrated', ...evidence, integratedAs };
  }
  requireCondition(tips.integration === request.head, 'The integration tip changed; refresh Review.');
  const result = simulate(git, request, selected);
  assertUnchanged();
  return { outcome: 'preflight_only', ...evidence, ...result, publication: 'Not authorized by this check. The cumulative range gate does not accept a selective plan.' };
}

try {
  requireCondition(process.argv.length === 3, 'Pass the pinned feature request as a single JSON argument.');
  console.log(JSON.stringify(check(JSON.parse(process.argv[2])), null, 2));
} catch (error) {
  const gitError = error.stderr?.toString().trim().split('\n').at(-1);
  console.error(JSON.stringify({ outcome: 'blocked', reason: gitError || error.message }));
  process.exitCode = 1;
}
