#!/usr/bin/env node
'use strict';

// Pre-merge compile check for a candidate commit. A broken Desktop build costs
// 10-15 min on the Mac runner plus a full release cycle for the fix, so run
// this before merging to master:
//
//   node scripts/dev/premerge-compile-check.cjs <candidate> [--base origin/master]
//
// It never touches the working tree, index, HEAD or any branch of the checkout
// it runs in. It reads the candidate from git objects.
// It writes only under ~/.aglit-ai/premerge-check (override with --work): source
// snapshots of the base and candidate (about 300 MB each, the newest six kept),
// symlinks to --deps' node_modules, and cached base results.
//
//   1. Syntax (seconds): every changed TS/JS file is parsed from git objects,
//      changed JSON is parsed and checked for duplicate keys, and merge-conflict
//      markers are rejected. Catches stray JSX lines and similar.
//   2. Types (about 10-60 s per project): each touched package's tsconfig
//      projects are type-checked for the merge base and for the candidate, and
//      only errors the candidate ADDS are reported. Comparing against the base
//      keeps a stale or unbuilt dependency in the local checkout from causing
//      false alarms. The base result is cached.
//
// Options:
//   --base <ref>      merge target (default origin/master); the merge base is used
//   --repo <dir>      git repository holding both commits (default: this checkout)
//   --deps <dir>      checkout with installed node_modules (default: --repo)
//   --only a,b        type-check only these packages (names under packages/)
//   --also a,b        type-check these packages in addition to the touched ones
//   --syntax-only     skip the type stage
//   --all-projects    type-check every project of a touched package (default: only
//                     projects that compile a changed file, directly or by import)
//   --limit <seconds> per-project time limit (default 240); a project that needs
//                     longer is reported as not checked and does not fail the run
//   --work <dir>      scratch directory (default ~/.aglit-ai/premerge-check)
//   --json            print one JSON result object instead of text
//
// Exit code 0: nothing new is broken. 1: new syntax or type errors. 2: usage or
// environment problem (commit not found, no TypeScript in --deps).
// Limits: it does not run bundlers, native builds or the release privacy scan.
// When the candidate also changes a workspace dependency, the dependent package
// is checked against the build of that dependency found in --deps.

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const crypto = require('node:crypto');
const { spawn, spawnSync } = require('node:child_process');

function usage(message) {
  if (message) console.error(message);
  console.error('Usage: node scripts/dev/premerge-compile-check.cjs <candidate> [--base origin/master] [--repo dir] [--deps dir] [--only a,b] [--also a,b] [--syntax-only] [--all-projects] [--limit seconds] [--work dir] [--json]');
  process.exit(2);
}

const args = process.argv.slice(2);
const options = { base: 'origin/master', repo: path.resolve(__dirname, '../..'), only: null, also: [], syntaxOnly: false, json: false, allProjects: false, limit: 240,
  work: path.join(os.homedir(), '.aglit-ai', 'premerge-check') };
let candidate;
for (let index = 0; index < args.length; index++) {
  const arg = args[index];
  const value = () => { if (index + 1 >= args.length) usage('Missing value for ' + arg); return args[++index]; };
  if (arg === '--base') options.base = value();
  else if (arg === '--repo') options.repo = path.resolve(value());
  else if (arg === '--deps') options.deps = path.resolve(value());
  else if (arg === '--only') options.only = value().split(',').filter(Boolean);
  else if (arg === '--also') options.also = value().split(',').filter(Boolean);
  else if (arg === '--work') options.work = path.resolve(value());
  else if (arg === '--syntax-only') options.syntaxOnly = true;
  else if (arg === '--all-projects') options.allProjects = true;
  else if (arg === '--limit') options.limit = Math.max(10, Number(value()) || 240);
  else if (arg === '--json') options.json = true;
  else if (arg === '--help' || arg === '-h') usage();
  else if (arg.startsWith('-')) usage('Unknown option ' + arg);
  else if (candidate === undefined) candidate = arg;
  else usage('Only one candidate commit is accepted');
}
if (!candidate) usage('Name the candidate commit or ref');
options.deps ??= options.repo;

const say = options.json ? () => {} : text => console.log(text);
function git(argv, settings = {}) {
  const result = spawnSync('git', argv, { cwd: options.repo, encoding: settings.encoding === null ? undefined : 'utf8',
    maxBuffer: 256 * 1024 ** 2, env: { ...process.env, ...settings.env }, input: settings.input });
  if (result.status !== 0) {
    if (settings.optional) return null;
    throw Error('git ' + argv.slice(0, 3).join(' ') + ' failed: ' + String(result.stderr || result.error || '').trim().slice(0, 400));
  }
  return result.stdout;
}
function commit(ref) {
  const sha = git(['rev-parse', '--verify', '--quiet', ref + '^{commit}'], { optional: true });
  if (!sha) { console.error('Commit not found in ' + options.repo + ': ' + ref + ' (fetch it first, e.g. git fetch origin <branch>)'); process.exit(2); }
  return sha.trim();
}

const candidateSha = commit(candidate), baseTip = commit(options.base);
const baseSha = (git(['merge-base', baseTip, candidateSha], { optional: true }) || '').trim();
if (!baseSha) { console.error('No merge base between ' + options.base + ' and ' + candidate); process.exit(2); }
const changed = git(['diff', '--no-renames', '--name-only', '-z', '--diff-filter=ACMR', baseSha, candidateSha]).split('\0').filter(Boolean);

let ts;
try { ts = require(require.resolve('typescript', { paths: [options.deps, path.join(options.deps, 'packages/desktop-app')] })); }
catch { console.error('TypeScript is not installed under ' + options.deps + ' (pass --deps <checkout with node_modules>)'); process.exit(2); }
const tscBin = path.join(path.dirname(require.resolve('typescript/package.json', { paths: [options.deps, path.join(options.deps, 'packages/desktop-app')] })), 'bin', 'tsc');

const started = Date.now();
say('Candidate ' + candidateSha.slice(0, 12) + ' against ' + options.base + ' (merge base ' + baseSha.slice(0, 12) + '): ' + changed.length + ' changed file(s)');

// ---- Stage 1: syntax, from git objects ------------------------------------
const SCRIPT = /\.(?:ts|tsx|mts|cts|js|jsx|cjs|mjs)$/;
const TEXT = /\.(?:ts|tsx|mts|cts|js|jsx|cjs|mjs|json|ya?ml|md|css|html|sh|py|plist)$/;
const scriptKind = file => file.endsWith('.tsx') ? ts.ScriptKind.TSX : file.endsWith('.jsx') ? ts.ScriptKind.JSX
  : /\.(?:js|cjs|mjs)$/.test(file) ? ts.ScriptKind.JS : ts.ScriptKind.TS;
const syntaxErrors = [];
function position(source, start) {
  const at = source.getLineAndCharacterOfPosition(start);
  return (at.line + 1) + ':' + (at.character + 1);
}
function duplicateKeys(source, node, found) {
  if (ts.isObjectLiteralExpression(node)) {
    const seen = new Set();
    for (const property of node.properties) {
      const name = property.name && (property.name.text ?? property.name.getText(source));
      if (name !== undefined && seen.has(name)) found.push({ start: property.getStart(source), name });
      seen.add(name);
    }
  }
  ts.forEachChild(node, child => duplicateKeys(source, child, found));
}
let parsed = 0;
for (const file of changed) {
  if (!TEXT.test(file)) continue;
  const text = git(['show', candidateSha + ':' + file], { optional: true });
  if (text === null) continue;
  const marker = /^(?:<{7} |>{7} |={7}$)/m.exec(text);
  if (marker && !file.endsWith('.md')) {
    syntaxErrors.push(file + ':' + (text.slice(0, marker.index).split('\n').length) + ' merge conflict marker');
    continue;
  }
  if (SCRIPT.test(file)) {
    // Bundles and generated output are not source; skip very large files.
    if (text.length > 4 * 1024 ** 2) continue;
    parsed++;
    const source = ts.createSourceFile(file, text, ts.ScriptTarget.Latest, false, scriptKind(file));
    for (const diagnostic of (source.parseDiagnostics || []).slice(0, 5))
      syntaxErrors.push(file + ':' + position(source, diagnostic.start || 0) + ' ' + ts.flattenDiagnosticMessageText(diagnostic.messageText, ' '));
  } else if (file.endsWith('.json')) {
    parsed++;
    const source = ts.parseJsonText(file, text);
    // tsconfig-style files allow comments and trailing commas; only strict JSON otherwise.
    const relaxed = /(?:^|\/)(?:tsconfig[^/]*|jsconfig[^/]*|\.eslintrc|launch|settings|extensions)\.json$/.test(file) || file.includes('/.vscode/');
    if (!relaxed) { try { JSON.parse(text); } catch (error) { syntaxErrors.push(file + ' invalid JSON: ' + String(error.message).slice(0, 160)); continue; } }
    else for (const diagnostic of (source.parseDiagnostics || []).slice(0, 3))
      syntaxErrors.push(file + ':' + position(source, diagnostic.start || 0) + ' ' + ts.flattenDiagnosticMessageText(diagnostic.messageText, ' '));
    const duplicates = [];
    duplicateKeys(source, source, duplicates);
    // In JSON the last duplicate silently wins (a second package.json script key hides the first).
    for (const duplicate of duplicates.slice(0, 5)) syntaxErrors.push(file + ':' + position(source, duplicate.start) + ' duplicate key "' + duplicate.name + '"');
  }
}
say('Syntax: parsed ' + parsed + ' file(s), ' + syntaxErrors.length + ' error(s) in ' + ((Date.now() - started) / 1000).toFixed(1) + ' s');
for (const line of syntaxErrors) say('  ✘ ' + line);

// ---- Stage 2: types, base against candidate --------------------------------
const packagesIn = sha => new Set(git(['ls-tree', '--name-only', sha, 'packages/']).split('\n').filter(Boolean).map(name => name.slice('packages/'.length)));
const candidatePackages = packagesIn(candidateSha);
const touched = new Set();
for (const file of changed) {
  const match = /^packages\/([^/]+)\/(.+)$/.exec(file);
  if (match && candidatePackages.has(match[1]) && (/\.(?:ts|tsx|mts|cts|d\.ts)$/.test(match[2]) || /(?:^|\/)(?:package|tsconfig[^/]*)\.json$/.test(match[2]))) touched.add(match[1]);
}
let selected = options.only ? options.only : [...new Set([...touched, ...options.also])];
selected = selected.filter(name => candidatePackages.has(name)).sort();

// A package's projects: tsconfig*.json at its root and in api/. Base, dev,
// publish and module-format variants are not type-check entry points, and a
// *.typecheck.json replaces its plain sibling.
function projects(sha, name) {
  const listed = git(['ls-tree', '--name-only', sha, 'packages/' + name + '/', 'packages/' + name + '/api/']).split('\n').filter(Boolean);
  let configs = listed.filter(file => /\/tsconfig(?:\.[a-z]+)*\.json$/.test(file) && !/\.(?:base|dev|publish|esm|cjs|build)\.json$/.test(file));
  configs = configs.filter(file => !configs.includes(file.replace(/\.json$/, '.typecheck.json')));
  return configs;
}
const SOURCE = /\.(?:ts|tsx|mts|cts|js|jsx|cjs|mjs|json)$/;
function materialize(sha) {
  const directory = path.join(options.work, 'trees', sha), done = path.join(directory, '.complete');
  if (fs.existsSync(done)) return directory;
  fs.rmSync(directory, { recursive: true, force: true });
  fs.mkdirSync(directory, { recursive: true, mode: 0o700 });
  // A private index: the checkout's own index and working tree are not read or written.
  const index = path.join(options.work, 'index-' + sha + '-' + process.pid);
  const env = { GIT_INDEX_FILE: index };
  try {
    git(['read-tree', sha], { env });
    const files = git(['ls-tree', '-r', '--name-only', '-z', sha, '--', 'packages', 'tsconfig.base.json', 'package.json'])
      .split('\0').filter(file => file && SOURCE.test(file));
    git(['checkout-index', '-z', '--stdin', '--prefix=' + directory + path.sep], { env, input: files.join('\0') + '\0' });
  } finally { fs.rmSync(index, { force: true }); fs.rmSync(index + '.lock', { force: true }); }
  // Installed dependencies come from --deps; nothing is installed or built here.
  const link = relative => {
    const target = path.join(options.deps, relative), place = path.join(directory, relative);
    if (!fs.existsSync(target) || !fs.existsSync(path.dirname(place))) return;
    fs.rmSync(place, { recursive: true, force: true });
    fs.symlinkSync(target, place);
  };
  link('node_modules');
  for (const name of fs.readdirSync(path.join(directory, 'packages'))) link(path.join('packages', name, 'node_modules'));
  fs.writeFileSync(done, new Date().toISOString() + '\n');
  return directory;
}
function typeCheck(tree, project) {
  return new Promise(resolve => {
    const began = Date.now();
    const child = spawn(process.execPath, ['--max-old-space-size=6144', tscBin, '--noEmit', '--pretty', 'false', '-p', project],
      { cwd: tree, stdio: ['ignore', 'pipe', 'pipe'] });
    let output = '';
    child.stdout.on('data', chunk => { output += chunk; });
    child.stderr.on('data', chunk => { output += chunk; });
    let timedOut = false;
    const timer = setTimeout(() => { timedOut = true; child.kill('SIGKILL'); }, options.limit * 1000);
    child.on('close', (code, signal) => {
      clearTimeout(timer);
      if (timedOut) { resolve({ code, timedOut: true, errors: [], seconds: (Date.now() - began) / 1000 }); return; }
      const errors = output.split('\n').filter(line => /error TS\d+/.test(line)).map(line => line.split(tree + path.sep).join('').trim());
      resolve({ code, signal, errors, seconds: (Date.now() - began) / 1000, failed: code !== 0 && !errors.length ? output.trim().slice(-600) : undefined });
    });
  });
}
// The same error on another line is the same error: the candidate moves lines.
const normalize = line => line.replace(/\(\d+,\d+\)(?=: error TS)/, '');
function added(base, next) {
  const counts = new Map();
  for (const line of base) counts.set(normalize(line), (counts.get(normalize(line)) || 0) + 1);
  const fresh = [];
  for (const line of next) {
    const key = normalize(line), left = counts.get(key) || 0;
    if (left > 0) counts.set(key, left - 1); else fresh.push(line);
  }
  return fresh;
}
// Whether a project compiles a changed file, read in the candidate tree: one it
// names itself (include/files) or one its files import. The Electron project
// reaches api/ services only through imports; checking named files alone
// skipped it when an api/ signature changed under an Electron caller
// (7ea2ee36b0 broke every Mac project remount that way). A project that
// compiles no changed file is skipped by default.
function ownsChangedFile(tree, project) {
  try {
    const file = path.join(tree, project);
    const config = ts.readConfigFile(file, ts.sys.readFile);
    if (config.error) return true;
    const parsed = ts.parseJsonConfigFileContent(config.config, ts.sys, path.dirname(file));
    const wanted = new Set(changed);
    if (parsed.fileNames.some(name => wanted.has(path.relative(tree, name)))) return true;
    // Resolve the import graph only (no type checking): a few seconds per project.
    const program = ts.createProgram({ rootNames: parsed.fileNames, options: { ...parsed.options, noEmit: true, incremental: false, composite: false } });
    return program.getSourceFiles().some(source => wanted.has(path.relative(tree, source.fileName)));
  } catch { return true; }
}
function prune() {
  const root = path.join(options.work, 'trees');
  if (!fs.existsSync(root)) return;
  const entries = fs.readdirSync(root).map(name => ({ name, at: fs.statSync(path.join(root, name)).mtimeMs })).sort((a, b) => b.at - a.at);
  for (const entry of entries.slice(6)) if (![candidateSha, baseSha].includes(entry.name)) fs.rmSync(path.join(root, entry.name), { recursive: true, force: true });
}

(async () => {
  const typeResults = [];
  let newTypeErrors = 0;
  if (!options.syntaxOnly && selected.length) {
    fs.mkdirSync(path.join(options.work, 'results'), { recursive: true, mode: 0o700 });
    const basePackages = packagesIn(baseSha);
    const stageStarted = Date.now();
    const baseTree = materialize(baseSha), candidateTree = materialize(candidateSha);
    say('Types: ' + selected.join(', ') + ' (sources prepared in ' + ((Date.now() - stageStarted) / 1000).toFixed(1) + ' s)');
    const depsHead = (spawnSync('git', ['rev-parse', 'HEAD'], { cwd: options.deps, encoding: 'utf8' }).stdout || '').trim();
    for (const name of selected) {
      const others = [...new Set(changed.map(file => /^packages\/([^/]+)\//.exec(file)?.[1]).filter(other => other && other !== name))];
      for (const project of projects(candidateSha, name)) {
        if (!options.allProjects && !ownsChangedFile(candidateTree, project)) { say('  - ' + project + ': compiles no changed file (use --all-projects to check it)'); continue; }
        const inBase = basePackages.has(name) && projects(baseSha, name).includes(project);
        const key = crypto.createHash('sha256').update([baseSha, project, options.deps, depsHead, ts.version].join('\n')).digest('hex').slice(0, 24);
        const cacheFile = path.join(options.work, 'results', key + '.json');
        let cached = null;
        try { cached = JSON.parse(fs.readFileSync(cacheFile, 'utf8')); } catch { /* Not cached yet. */ }
        const [base, next] = await Promise.all([
          !inBase ? { errors: [], seconds: 0 } : cached ?? typeCheck(baseTree, project),
          typeCheck(candidateTree, project),
        ]);
        if (base.timedOut || next.timedOut) {
          typeResults.push({ project, notChecked: 'exceeded ' + options.limit + ' s' });
          say('  ? ' + project + ': NOT CHECKED, exceeded the ' + options.limit + ' s limit on this machine (raise --limit, or run where it is idle)');
          continue;
        }
        if (inBase && !cached && !base.failed && !base.signal) fs.writeFileSync(cacheFile, JSON.stringify(base));
        const fresh = added(base.errors, next.errors);
        const broken = next.failed || next.signal ? (next.signal ? 'type-check was killed (' + next.signal + ')' : next.failed) : undefined;
        newTypeErrors += fresh.length + (broken && !(base.failed || base.signal) ? 1 : 0);
        typeResults.push({ project, newErrors: fresh, baseErrors: base.errors.length, candidateErrors: next.errors.length, seconds: Number(next.seconds.toFixed(1)), ...(broken ? { failed: broken } : {}) });
        say('  ' + (fresh.length || broken ? '✘' : '✓') + ' ' + project + ': ' + fresh.length + ' new error(s) (base ' + base.errors.length + ', candidate ' + next.errors.length + ') in ' + next.seconds.toFixed(0) + ' s' + (cached ? ', base cached' : ''));
        for (const line of fresh.slice(0, 20)) say('      ' + line.slice(0, 400));
        if (fresh.length > 20) say('      … ' + (fresh.length - 20) + ' more');
        if (broken) say('      ' + String(broken).slice(0, 400));
        if (fresh.length && others.length) say('      Note: the candidate also changes ' + others.slice(0, 6).map(other => 'packages/' + other).join(', ') + '; this project was checked against the build of those found in ' + options.deps + '.');
      }
    }
    prune();
  } else if (!options.syntaxOnly) say('Types: no TypeScript package touched');

  const ok = !syntaxErrors.length && !newTypeErrors;
  const seconds = Number(((Date.now() - started) / 1000).toFixed(1));
  if (options.json) console.log(JSON.stringify({ kind: 'aglit-premerge-compile-check-v1', candidate: candidateSha, base: baseSha, changedFiles: changed.length, ok, syntaxErrors, types: typeResults, seconds }));
  else say((ok ? 'PASS' : 'FAIL') + ': ' + syntaxErrors.length + ' syntax error(s), ' + newTypeErrors + ' new type error(s), ' + seconds + ' s');
  process.exit(ok ? 0 : 1);
})().catch(error => { console.error(error?.stack || String(error)); process.exit(2); });
