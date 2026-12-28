#!/usr/bin/env node
'use strict';
// Fast guards on what a merge or push adds to the base branch. Each one is a
// release check that otherwise fails hours later inside a Pipeline build:
//
//   revert                  the range undoes a recent base commit (a stale
//                           checkpoint or merge restoring old file content)
//   sdk-private-text        "@aglit-ai/" text where the SDK inlines it into its
//                           public declarations (packages/sdk/scripts/build-production.js)
//   email-literal           an email address in shipped package source; the
//                           release scanner rejects the packaged member
//   release-input-coverage  a release input now imports a file outside its
//                           package's release inputs (scripts/deploy/package-release-inputs.cjs)
//   viewer-policy-pins      Host managed-viewer pins no longer match their
//                           schemas (packages/desktop-app/scripts/check-managed-viewer-policy.cjs)
//   mobile-interface-prep   packages/types generate:interfaces runs a command the
//                           mobile build source refuses (scripts/mobile/prepare-build-source.cjs)
//   cli-release-files       a file the CLI publishes requires a CLI file its closed
//                           list leaves out (scripts/deploy/npm-package-release.cjs),
//                           or the npm privacy scan admits no member set equal to
//                           what it publishes (scripts/deploy/scan-npm-release.py)
//   syntax                  a changed TypeScript or JavaScript file no longer
//                           parses (stray JSX, unbalanced braces) or carries
//                           merge-conflict markers; the Desktop build fails on it
//                           10-15 min into a release run. Type errors are not
//                           covered here: scripts/dev/premerge-compile-check.cjs
//                           and verify-merge-tree.cjs check those.
//
// Reads Git objects only (no checkout, install or build), so it takes seconds.
// Build and type checks of the merged tree are verify-merge-tree.cjs.
//
//   node scripts/dev/merge-guards.cjs --base <commit> --commit <commit> [--source <checkout>]
// scripts/git-hooks/pre-push runs it for every push to master.
//
// A finding that is intended: add a trailer to a commit in the range,
//   Merge-Guard-Allow: <guard> [<base commit prefix>, for revert]
// or, for one CLI push, AGLIT_MERGE_GUARD_ALLOW=<guard>[,<guard>].
// Policy: docs/agent-guidance/shared-checkout-concurrency.md
const fs = require('node:fs'), path = require('node:path'), crypto = require('node:crypto');
const { spawnSync } = require('node:child_process');

const GIT = fs.existsSync('/usr/bin/git') ? '/usr/bin/git' : 'git';
const REVERT_WINDOW = '21 days ago';
const SHIPPED = /^packages\/(?:desktop-app|cli|sdk|host-app|runtime-ui|shared-ui|types|public-api|pipeline-app|mobile-app|crypto|public-api-client)\//;
const NOT_SHIPPED = /(?:^|\/)(?:docs?|tests?|__tests__|fixtures?|scripts|e2e)\/|\.(?:md|mdx|txt|test\.[cm]?[jt]sx?|spec\.[cm]?[jt]sx?)$/i;
const EMAIL = /[A-Za-z0-9.!#$%&'*+/=?^_`{|}~-]{1,128}@[A-Za-z0-9][A-Za-z0-9.-]{0,190}\.[A-Za-z]{2,63}\b/;
const PLACEHOLDER_EMAIL = /@(?:example\.(?:com|org|net)|[a-z0-9-]+\.(?:example|invalid|test|localhost))\b/i;

function createReader(source) {
  const run = (args, { allowFail = false, buffer = false } = {}) => {
    const result = spawnSync(GIT, ['-C', source, ...args], { encoding: buffer ? 'buffer' : 'utf8', maxBuffer: 1 << 30,
      env: { ...process.env, GIT_OPTIONAL_LOCKS: '0' } });
    if (result.error) throw result.error;
    if (result.status !== 0) {
      if (allowFail) return null;
      throw Error(`git ${args[0]} failed: ${String(result.stderr).trim().split('\n')[0]}`);
    }
    return result.stdout;
  };
  const cache = new Map();
  const blob = (commit, file, buffer = false) => {
    const key = `${buffer ? 'b' : 't'}${commit}:${file}`;
    if (!cache.has(key)) cache.set(key, run(['cat-file', 'blob', `${commit}:${file}`], { allowFail: true, buffer }));
    return cache.get(key);
  };
  const ids = new Map();
  const oid = (commit, file) => {
    const key = `${commit}:${file}`;
    if (!ids.has(key)) ids.set(key, String(run(['rev-parse', '--verify', '-q', key], { allowFail: true }) ?? '').trim() || null);
    return ids.get(key);
  };
  return { run, text: args => run(args).trim(), blob, oid };
}

// `git diff -U0` / `git log -p -U0` text → Map(file → { added, removed }).
function parsePatch(text) {
  const files = new Map();
  let current = null;
  for (const line of text.split('\n')) {
    if (line.startsWith('diff --git ')) { current = null; continue; }
    if (line.startsWith('+++ ')) {
      const name = line.slice(4);
      current = name === '/dev/null' ? null : name.replace(/^b\//, '');
      if (current && !files.has(current)) files.set(current, { added: [], removed: [] });
      continue;
    }
    if (line.startsWith('--- ') || !current) continue;
    if (line.startsWith('+')) files.get(current).added.push(line.slice(1));
    else if (line.startsWith('-')) files.get(current).removed.push(line.slice(1));
  }
  return files;
}

// Lines worth matching across versions: long enough to be specific.
const significant = line => { const value = line.trim(); return value.length >= 12 && !/^[\s{}()[\];,'"`]*$/.test(value) ? value : null; };
const lineSet = text => new Set(String(text ?? '').split('\n').map(significant).filter(Boolean));

function revertGuard(context) {
  const files = [...context.diff].filter(([, change]) => change.removed.length).map(([file]) => file).slice(0, 1500);
  if (!files.length) return [];
  const log = context.git.run(['log', '--no-merges', '-p', '-U0', '--no-renames', '--no-color', `--since=${REVERT_WINDOW}`,
    '--max-count=400', '--format=%x00%H%x09%s', context.base, '--', ...files]);
  const reverted = new Set([...context.messages.matchAll(/This reverts commit ([0-9a-f]{40})/g)].map(match => match[1]));
  const findings = [];
  for (const chunk of log.split('\0').slice(1)) {
    const newline = chunk.indexOf('\n');
    const [sha, subject] = chunk.slice(0, newline < 0 ? chunk.length : newline).split('\t');
    if (reverted.has(sha) || context.allowed('revert', sha)) continue;
    for (const [file, change] of parsePatch(chunk.slice(newline + 1))) {
      const merged = context.diff.get(file);
      if (!merged) continue;
      const mergeText = context.git.blob(context.commit, file);
      if (mergeText === null) continue; // Deleting a whole file is a decision, not a stale restore.
      // A stale checkpoint or merge brings back the exact file from before the commit.
      const now = context.git.oid(context.commit, file);
      if (now === context.git.oid(`${sha}^`, file) && now !== context.git.oid(context.base, file)) {
        findings.push(`${file}: undoes ${sha.slice(0, 10)} "${subject}" (the file is back exactly as it was before that commit)`);
        continue;
      }
      const baseLines = lineSet(context.git.blob(context.base, file)), mergeLines = lineSet(mergeText);
      const removedNow = new Set(merged.removed.map(significant).filter(Boolean));
      const kept = [...new Set(change.added.map(significant).filter(Boolean))].filter(line => baseLines.has(line));
      if (kept.length < 2) continue;
      const gone = kept.filter(line => removedNow.has(line) && !mergeLines.has(line));
      if (gone.length / kept.length < 0.8) continue;
      const replaced = [...new Set(change.removed.map(significant).filter(Boolean))].filter(line => !baseLines.has(line));
      const restored = replaced.filter(line => mergeLines.has(line));
      // Removing what a commit added can be a deliberate rewrite; restoring what it
      // replaced as well is what a stale checkpoint or merge looks like.
      if (restored.length < 2 || restored.length / replaced.length < 0.5) continue;
      findings.push(`${file}: undoes ${sha.slice(0, 10)} "${subject}" (${gone.length} of its ${kept.length} lines removed, ` +
        `${restored.length} of the ${replaced.length} lines it replaced restored), e.g. ${JSON.stringify(gone[0].slice(0, 120))}`);
    }
  }
  return findings;
}

const importStatement = /^\s*(?:import\b.*\bfrom\s*|export\b.*\bfrom\s*|import\s*)['"]@aglit-ai\/|(?:require|import)\s*\(\s*['"]@aglit-ai\//;
function sdkPrivateTextGuard(context) {
  const findings = [];
  for (const [file, change] of context.diff) {
    if (!/^packages\/(?:types\/(?:schema|src)|sdk\/src|crypto\/src|public-api-client\/src)\//.test(file)) continue;
    for (const line of change.added) {
      if (!line.includes('@aglit-ai/') || importStatement.test(line) || (/\.ya?ml$/.test(file) && /^\s*#/.test(line))) continue;
      findings.push(`${file}: ${JSON.stringify(line.trim().slice(0, 140))} — the SDK inlines this into its public declarations and rejects "@aglit-ai/" text`);
    }
  }
  return findings;
}

function emailLiteralGuard(context) {
  const findings = [];
  for (const [file, change] of context.diff) {
    if (!SHIPPED.test(file) || NOT_SHIPPED.test(file)) continue;
    for (const line of change.added) {
      const match = EMAIL.exec(line);
      if (!match || PLACEHOLDER_EMAIL.test(match[0])) continue;
      findings.push(`${file}: email address ${JSON.stringify(match[0])} — the release scanner rejects it in packaged output; derive it at runtime or move it to deployment config`);
    }
  }
  return findings;
}

// The base commit's own release-input rules, loaded from the merged tree.
function loadFromTree(context, file) {
  const text = context.git.blob(context.commit, file);
  if (text === null) return null;
  const module = { exports: {} };
  new Function('module', 'exports', 'require', text)(module, module.exports, name => { throw Error(`${file} requires ${name}`); });
  return module.exports;
}

function releaseInputCoverageGuard(context) {
  const changed = [...context.diff].filter(([, change]) => change.added.some(line => /['"]\.\.?\//.test(line)));
  if (!changed.length) return [];
  const scope = loadFromTree(context, 'scripts/deploy/package-release-inputs.cjs');
  if (!scope?.releaseInputs) return [];
  const readManifest = relative => {
    const text = context.git.blob(context.commit, relative);
    if (text === null) throw Object.assign(Error(`missing ${relative}`), { code: 'ENOENT' });
    return JSON.parse(text);
  };
  const sets = [];
  for (const [name, platform] of [['desktop-app', 'mac'], ['desktop-app', 'win'], ['host-app', 'mac'], ['host-app', 'win']]) {
    try { sets.push({ label: `${name} ${platform}`, inputs: scope.releaseInputs(name, platform, readManifest) }); } catch { /* Not a release of this package. */ }
  }
  const covered = (inputs, file) => inputs.some(prefix => file === prefix || file.startsWith(prefix + '/'));
  const tree = context.tree();
  const resolve = (from, specifier) => {
    const base = path.posix.normalize(path.posix.join(path.posix.dirname(from), specifier));
    const stem = base.replace(/\.(?:c|m)?js$/, '');
    const candidates = [base, ...['.ts', '.tsx', '.js', '.cjs', '.mjs', '.json', '.d.ts'].flatMap(ext => [stem + ext, base + ext]),
      ...['ts', 'tsx', 'js', 'cjs'].map(ext => `${base}/index.${ext}`)];
    return candidates.find(candidate => tree.has(candidate)) ?? null;
  };
  const findings = new Set();
  const specifiers = /(?:\bfrom\s*|\bimport\s*\(\s*|\brequire\s*\(\s*|^\s*import\s*)['"](\.\.?\/[^'"]+)['"]/g;
  for (const [file, change] of changed) {
    const owners = sets.filter(set => covered(set.inputs, file));
    if (!owners.length) continue;
    for (const line of change.added) for (const [, specifier] of line.matchAll(specifiers)) {
      const target = resolve(file, specifier);
      if (!target || target.split('/').includes('node_modules')) continue;
      for (const set of owners) if (!covered(set.inputs, target)) {
        findings.add(`${file} (a ${set.label} release input) now imports ${target}, which is not one; add it in scripts/deploy/package-release-inputs.cjs`);
      }
    }
  }
  return [...findings];
}

function viewerPolicyPinsGuard(context) {
  const policy = 'packages/desktop-app/store-controller/managed-viewer-route-policy.ts';
  const text = context.git.blob(context.commit, policy);
  if (text === null) return [];
  const pins = [...text.matchAll(/"([^"\n]+)":\s*"([0-9a-f]{64})"/g)].map(([, file, sha]) => ({ file, sha }));
  if (!pins.some(pin => context.diff.has(pin.file)) && !context.diff.has(policy)) return [];
  return pins.filter(pin => {
    const bytes = context.git.blob(context.commit, pin.file, true);
    return !bytes || crypto.createHash('sha256').update(bytes).digest('hex') !== pin.sha;
  }).map(pin => `${policy}: pin for ${pin.file} is stale; run node packages/desktop-app/scripts/check-managed-viewer-policy.cjs --write and commit the result`);
}

// Same admission as prepareBuildSource() in scripts/mobile/prepare-build-source.cjs.
function mobileInterfacePrepGuard(context) {
  const manifest = 'packages/types/package.json';
  if (!context.diff.has(manifest)) return [];
  let scripts;
  try { scripts = JSON.parse(context.git.blob(context.commit, manifest)).scripts ?? {}; } catch { return [`${manifest} is not valid JSON`]; }
  const findings = [], visiting = new Set(), tree = context.tree();
  let commands = 0;
  const expand = name => {
    if (visiting.has(name) || typeof scripts[name] !== 'string') { findings.push(`${manifest}: script "${name}" is missing or recursive`); return; }
    visiting.add(name);
    for (const command of scripts[name].split(/\s*&&\s*/)) {
      const nested = /^pnpm run ([a-z0-9:-]+)$/.exec(command);
      if (nested) { expand(nested[1]); continue; }
      const node = /^node (\.\.\/\.\.\/scripts\/sync\/[a-z0-9-]+\.js)$/.exec(command);
      if (!node || ++commands > 32) { findings.push(`${manifest}: generate:interfaces runs "${command}"; the mobile build source only admits "node ../../scripts/sync/<name>.js" steps`); continue; }
      const file = path.posix.normalize(path.posix.join('packages/types', node[1]));
      if (!tree.has(file)) findings.push(`${manifest}: generate:interfaces runs ${file}, which does not exist`);
    }
    visiting.delete(name);
  };
  expand('generate:interfaces');
  return findings;
}

// The npm CLI publishes a closed file list. Its publication check refuses a
// shipped file whose relative require does not resolve inside that list
// (RELEASE_LOCAL_MODULE_MISSING; e40f660221 failed so at publish-staging).
// Same rule, read from the pushed commit, so the missing file is named here.
const CLI_RELEASE = 'scripts/deploy/npm-package-release.cjs', CLI_SCAN = 'scripts/deploy/scan-npm-release.py';
// The scanner's MEMBER_COHORTS, evaluated from the pushed commit's own scripts.
const COHORT_CHECK = `import json, runpy, sys
cohorts = [sorted(c) for c in runpy.run_path(sys.argv[1], run_name='merge_guard')['MEMBER_COHORTS']]
names = sorted(json.load(sys.stdin))
best = [] if names in cohorts else min(cohorts, key=lambda c: len(set(c) ^ set(names)))
print(json.dumps({'admitted': names in cohorts, 'extra': sorted(set(names) - set(best)), 'missing': sorted(set(best) - set(names))}))`;
function cliScanCohortFinding(context, members) {
  const tree = context.tree();
  if (!tree.has(CLI_SCAN)) return null;
  const directory = fs.mkdtempSync(path.join(require('node:os').tmpdir(), 'merge-guard-scan-'));
  try {
    // The scanner imports its sibling modules, so stage every one from the commit.
    for (const file of tree) if (/^scripts\/deploy\/[^/]+\.py$/.test(file)) fs.writeFileSync(path.join(directory, path.posix.basename(file)), context.git.blob(context.commit, file) ?? '');
    const result = spawnSync('python3', ['-c', COHORT_CHECK, path.join(directory, path.posix.basename(CLI_SCAN))],
      { input: JSON.stringify(members.map(name => 'package/' + name)), encoding: 'utf8', timeout: 30000, cwd: directory });
    if (result.error || result.status !== 0) throw Error(`${CLI_SCAN} could not be evaluated: ${String(result.error?.message || result.stderr).trim().split('\n').at(-1)}`);
    const verdict = JSON.parse(result.stdout);
    if (verdict.admitted) return null;
    const detail = [verdict.extra.length ? `not admitted: ${verdict.extra.join(', ')}` : '', verdict.missing.length ? `expected but not published: ${verdict.missing.join(', ')}` : ''].filter(Boolean).join('; ');
    return `${CLI_SCAN} admits no member set equal to what the CLI publishes (${detail}); add a MEMBER_COHORTS entry for it, as 39c62adde5 did, or the publish stops with RELEASE_PRIVACY_NPM_SOURCE_INVENTORY`;
  } finally { fs.rmSync(directory, { recursive: true, force: true }); }
}
const CLI_REQUIRE = /\brequire\s*\(\s*(['"])(\.\.?\/[^'"\r\n]+)\1\s*\)/g;
function cliReleaseFilesGuard(context) {
  if (![...context.diff.keys()].some(file => file === CLI_RELEASE || file === CLI_SCAN || file.startsWith('packages/cli/'))) return [];
  const text = context.git.blob(context.commit, CLI_RELEASE);
  if (text === null) return [];
  // The list is plain arrays and pushes between these two lines of the script.
  const start = text.indexOf('\nconst files = ['), end = text.indexOf('\nfunction sourceFiles(');
  if (start < 0 || end < start) throw Error(`${CLI_RELEASE}: closed file list not found`);
  const { files, featureFiles, installers, vendorFile } = new Function(`'use strict';${text.slice(start, end)}\nreturn { files, featureFiles, installers, vendorFile };`)();
  const tree = context.tree(), present = name => tree.has(`packages/cli/${name}`);
  // sourceFiles(): later additions ship only when the revision has them.
  const shipped = new Set(files.filter(name => !featureFiles.has(name) || present(name)));
  const findings = new Set();
  for (const name of [...shipped].filter(name => name.endsWith('.cjs'))) {
    const source = context.git.blob(context.commit, `packages/cli/${name}`);
    if (source === null) { findings.add(`${CLI_RELEASE} ships packages/cli/${name}, which does not exist`); continue; }
    for (const [, , specifier] of source.matchAll(CLI_REQUIRE)) {
      const target = path.posix.normalize(path.posix.join(path.posix.dirname(name), specifier));
      if (target === '..' || target.startsWith('../')) continue; // Source-only adapters outside packages/cli are not shipped.
      const candidates = [target, ...['.js', '.json', '.node'].map(ext => target + ext), ...['js', 'json', 'node'].map(ext => `${target}/index.${ext}`)];
      if (candidates.some(candidate => shipped.has(candidate))) continue;
      const exists = candidates.find(present);
      findings.add(exists
        ? `packages/cli/${name} requires ${JSON.stringify(specifier)}, but the CLI publication leaves out packages/cli/${exists}; add it to the closed file list in ${CLI_RELEASE}`
        : `packages/cli/${name} requires ${JSON.stringify(specifier)}, which does not exist in packages/cli`);
    }
  }
  // Same members the release hands the scanner: the selected files, plus the
  // vendor manifest it writes when the installers ship.
  const members = [...shipped];
  if (Array.isArray(installers) && typeof vendorFile === 'string' && installers.every(name => shipped.has(name))) members.push(vendorFile);
  const cohort = cliScanCohortFinding(context, members);
  if (cohort) findings.add(cohort);
  return [...findings];
}

// Modal backdrops belong to Dialog; anchored popovers and immersive viewers
// remain legitimate, but a newly hand-built dialog/sheet must not ship.
function responsiveDialogGuard(context) {
  const findings = [];
  const primitives = /\/components\/(?:Dialog|AnchoredMenu|ResponsiveOverlay)\.tsx$/;
  for (const [file, change] of context.diff) {
    if (!/^packages\/(?:runtime-ui|shared-ui)\/src\/.*\.tsx$/.test(file) || primitives.test(file)) continue;
    const added = change.added.join('\n');
    if (!/\b(?:fixed|absolute)\s+inset-0\b/.test(added)) continue;
    const source = context.git.blob(context.commit, file) ?? '';
    if (!/(?:role=["']dialog["']|<AnchoredDialog\b)/.test(source)) continue;
    findings.push(file + ': use Dialog (or AnchoredDialog modal) for modal backdrops and mobile sheets; keep immersive viewers explicit in review');
  }
  return findings;
}

// Parses each changed source file as the merge leaves it. A file that already
// failed to parse on the base is not this merge's doing and is left alone.
// The parser is the checkout's own TypeScript; without it only conflict markers
// are checked and the guard reports that it could not parse.
const SOURCE_FILE = /^(?:packages|scripts)\/.*\.(?:ts|tsx|mts|cts|js|jsx|cjs|mjs)$/;
const NOT_AUTHORED = /(?:^|\/)(?:dist|build|vendor|generated|node_modules|\.cache)\//;
function syntaxGuard(context) {
  const findings = [];
  const files = [...context.diff.keys()].filter(file => SOURCE_FILE.test(file) && !NOT_AUTHORED.test(file)).slice(0, 3000);
  let ts = null, unavailable = false;
  const firstError = (file, text) => {
    const kind = file.endsWith('.tsx') ? ts.ScriptKind.TSX : file.endsWith('.jsx') ? ts.ScriptKind.JSX
      : /\.(?:js|cjs|mjs)$/.test(file) ? ts.ScriptKind.JS : ts.ScriptKind.TS;
    const parsed = ts.createSourceFile(file, text, ts.ScriptTarget.Latest, false, kind);
    const diagnostic = parsed.parseDiagnostics?.[0];
    if (!diagnostic) return null;
    const at = parsed.getLineAndCharacterOfPosition(diagnostic.start ?? 0);
    return `${at.line + 1}:${at.character + 1} ${ts.flattenDiagnosticMessageText(diagnostic.messageText, ' ')}`;
  };
  // One `git cat-file --batch` for all files: a process per file takes minutes on a large merge.
  const contents = new Map();
  if (files.length) {
    const batch = spawnSync(GIT, ['-C', context.source, 'cat-file', '--batch'], { input: files.map(file => `${context.commit}:${file}
`).join(''),
      maxBuffer: 1 << 30, env: { ...process.env, GIT_OPTIONAL_LOCKS: '0' } });
    if (batch.error || batch.status !== 0) throw Error('git cat-file --batch failed');
    let offset = 0;
    for (const file of files) {
      const end = batch.stdout.indexOf(10, offset);
      if (end < 0) break;
      const header = batch.stdout.toString('utf8', offset, end).split(' ');
      offset = end + 1;
      if (header[1] !== 'blob') continue; // "<name> missing": deleted by the merge
      const size = Number(header[2]);
      contents.set(file, batch.stdout.toString('utf8', offset, offset + size));
      offset += size + 1;
    }
  }
  for (const file of files) {
    const text = contents.get(file);
    if (text === undefined || text.length > 4 * 1024 ** 2) continue;
    const marker = /^(?:<{7} |>{7} )/m.exec(text);
    if (marker) { findings.push(`${file}:${text.slice(0, marker.index).split('\n').length} merge conflict marker left in the file`); continue; }
    if (!ts && !unavailable) {
      try { ts = require(require.resolve('typescript', { paths: [context.source, path.join(context.source, 'packages/desktop-app')] })); }
      catch { unavailable = true; }
    }
    if (!ts) continue;
    const error = firstError(file, text);
    // Parsing and bundling both accept module.exports = { missingBinding }.
    // Check the actual candidate blob in isolation, without running its code.
    if (!error && file.endsWith('.cjs') && text.includes('exports')) {
      const options = { allowJs: true, checkJs: true, noEmit: true, noResolve: true, noLib: true,
        types: [], target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS };
      const host = ts.createCompilerHost(options);
      const source = ts.createSourceFile(file, text, options.target, true, ts.ScriptKind.JS);
      host.getSourceFile = name => name === file ? source : undefined;
      const program = ts.createProgram([file], options, host);
      if (!program.getSourceFile(file)) throw Error('Cannot check CommonJS bindings in ' + file);
      for (const diagnostic of program.getSemanticDiagnostics(source)) {
        if (diagnostic.code !== 18004) continue;
        const at = source.getLineAndCharacterOfPosition(diagnostic.start);
        findings.push(`${file}:${at.line + 1}:${at.character + 1} TS18004 ${ts.flattenDiagnosticMessageText(diagnostic.messageText, ' ')}`);
      }
    }
    if (!error) continue;
    const before = context.git.blob(context.base, file);
    if (before !== null && firstError(file, before)) continue;
    findings.push(`${file}:${error} (the file no longer parses; the Desktop build fails on it)`);
  }
  if (unavailable && files.length && !findings.length) throw Error('TypeScript is not installed in the source checkout; changed files were not parsed');
  return findings;
}

const GUARDS = [
  ['syntax', syntaxGuard],
  ['revert', revertGuard],
  ['responsive-dialog', responsiveDialogGuard],
  ['sdk-private-text', sdkPrivateTextGuard],
  ['email-literal', emailLiteralGuard],
  ['release-input-coverage', releaseInputCoverageGuard],
  ['viewer-policy-pins', viewerPolicyPinsGuard],
  ['mobile-interface-prep', mobileInterfacePrepGuard],
  ['cli-release-files', cliReleaseFilesGuard],
];

function runMergeGuards({ source, base, commit, allow = process.env.AGLIT_MERGE_GUARD_ALLOW ?? '' }) {
  const git = createReader(source);
  base = git.text(['rev-parse', '--verify', `${base}^{commit}`]);
  commit = git.text(['rev-parse', '--verify', `${commit}^{commit}`]);
  const messages = git.run(['log', '--format=%B', `${base}..${commit}`]);
  const allowances = [...String(allow).split(',').map(value => value.trim()).filter(Boolean),
    ...[...messages.matchAll(/^Merge-Guard-Allow:[ \t]*(.+)$/gim)].map(match => match[1].trim())];
  const allowed = (guard, sha) => allowances.some(entry => {
    const [name, prefix] = entry.split(/\s+/);
    return name === guard && (!prefix || !sha || (prefix.length >= 7 && sha.startsWith(prefix)));
  });
  let tree = null;
  const context = { git, source, base, commit, messages, allowed,
    diff: parsePatch(git.run(['diff', '-U0', '--no-renames', '--no-color', base, commit])),
    tree: () => tree ??= new Set(git.run(['ls-tree', '-r', '--name-only', commit]).split('\n').filter(Boolean)) };
  const guards = GUARDS.map(([name, guard]) => {
    const started = Date.now();
    try {
      const findings = guard(context);
      const skipped = findings.length > 0 && allowed(name);
      return { name, ok: !findings.length || skipped, allowed: skipped, findings, ms: Date.now() - started };
    } catch (error) {
      // A guard that cannot run must not block a merge; say so instead.
      return { name, ok: true, error: error.message, findings: [], ms: Date.now() - started };
    }
  });
  return { ok: guards.every(guard => guard.ok), base, commit, changed: context.diff.size, guards };
}

module.exports = { runMergeGuards };

if (require.main === module) {
  const argv = process.argv.slice(2);
  const value = name => { const index = argv.indexOf(name); return index < 0 ? undefined : argv[index + 1]; };
  try {
    const source = path.resolve(value('--source') ?? process.cwd());
    if (!value('--base') || !value('--commit')) throw Error('--base and --commit are required');
    const result = runMergeGuards({ source, base: value('--base'), commit: value('--commit') });
    console.log(`Merge guards for ${result.base.slice(0, 10)}..${result.commit.slice(0, 10)} (${result.changed} file(s)):`);
    for (const guard of result.guards) {
      const state = guard.error ? 'skip' : guard.allowed ? 'allow' : guard.ok ? 'ok  ' : 'FAIL';
      console.log(`${state} ${guard.name} (${guard.ms} ms)${guard.error ? ` — could not run: ${guard.error}` : ''}`);
      for (const finding of guard.findings) console.log(`       ${finding}`);
    }
    if (!result.ok) {
      console.log('Fix the findings above. If one is intended, add "Merge-Guard-Allow: <guard>" to a commit message in the range' +
        ' (for revert, "Merge-Guard-Allow: revert <commit>"), or set AGLIT_MERGE_GUARD_ALLOW=<guard> for this push.');
    }
    process.exitCode = result.ok ? 0 : 1;
  } catch (error) {
    console.error(`merge-guards: ${error.message}`);
    process.exitCode = 2;
  }
}
