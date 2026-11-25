'use strict';

// Staging application lane only (Allen approved the overlay, 2026-11-24).
// A signed application update normally reuses the installed app's
// node_modules. When runtime-api or types changed, the update carries its own
// node_modules/@aglit-ai scope instead: runtime-api and types rebuilt at the
// source, every other workspace package copied byte for byte from the
// installed baseline, so exactly one copy of each workspace module loads.
// Third-party and native dependencies stay bound to the sealed shell. Anything
// this builder cannot reproduce exactly is a deliberate skip; the native
// release behind it delivers the change.
const fs = require('node:fs');
const path = require('node:path');
const { execFileSync } = require('node:child_process');

const OVERLAY_MARKER = 'aglit-application-overlay-v1';
const REBUILT = ['runtime-api', 'types'];
const VERIFIER = 'dist-electron/desktop-app/api/src/services/deploy/runtime-release.cjs';
const skip = (reason, detail) => Object.assign(Error('Application overlay ' + reason + (detail ? ': ' + detail : '')),
  { code: 'runtime_baseline_mismatch', overlayReason: reason });

function asarPath(baselineRoot) {
  if (path.basename(baselineRoot) !== 'app.asar.unpacked') throw Error('Baseline root must be the installed app.asar.unpacked');
  return path.join(path.dirname(baselineRoot), 'app.asar');
}
// Reads the installed app.asar with plain Node (no Electron asar support needed).
function openAsar(baselineRoot) {
  // Under Electron, node:fs presents app.asar as a directory; read the file itself.
  const raw = process.versions.electron ? require('original-fs') : fs;
  const file = asarPath(baselineRoot);
  const fd = raw.openSync(file, 'r');
  const prefix = Buffer.alloc(16);
  if (raw.readSync(fd, prefix, 0, 16, 0) !== 16 || prefix.readUInt32LE(0) !== 4) { raw.closeSync(fd); throw Error('Invalid baseline app.asar header'); }
  const pickle = prefix.readUInt32LE(4), length = prefix.readUInt32LE(12);
  if (length < 2 || length > 64 * 1024 ** 2) { raw.closeSync(fd); throw Error('Invalid baseline app.asar header'); }
  const header = Buffer.alloc(length);
  if (raw.readSync(fd, header, 0, length, 16) !== length) { raw.closeSync(fd); throw Error('Invalid baseline app.asar header'); }
  const root = JSON.parse(header.toString('utf8')), base = 8 + pickle;
  const node = relative => relative.split('/').reduce((entry, part) => entry?.files?.[part], root);
  const read = (relative, entry = node(relative)) => {
    if (!entry || entry.files || entry.link) throw Error('Baseline file is not a regular app.asar entry: ' + relative);
    if (entry.unpacked) return fs.readFileSync(path.join(baselineRoot, relative));
    const bytes = Buffer.alloc(entry.size);
    if (entry.size && raw.readSync(fd, bytes, 0, entry.size, base + Number(entry.offset)) !== entry.size) throw Error('Truncated app.asar entry: ' + relative);
    return bytes;
  };
  return { node, read, close: () => raw.closeSync(fd) };
}

// The baseline verifier must accept overlay archives; older shells reject them.
// A capability probe: anything unreadable means no overlay, so the change stays native.
function baselineSupportsOverlay(baselineRoot) {
  if (process.platform !== 'darwin') return false;
  let asar;
  try {
    asar = openAsar(baselineRoot);
    const entry = asar.node(VERIFIER);
    return Boolean(entry) && asar.read(VERIFIER, entry).includes(OVERLAY_MARKER);
  } catch (error) {
    console.error(JSON.stringify({ kind: 'aglit-application-overlay-probe-v1', supported: false, reason: String(error?.message || error).slice(0, 300) }));
    return false;
  } finally { asar?.close(); }
}

// Every workspace package in the installed scope with its regular files.
// Nested node_modules are dependency copies, not package code; they are left out.
function baselineScope(asar) {
  const scope = asar.node('node_modules/@aglit-ai');
  if (!scope?.files) throw Error('Baseline workspace scope is unreadable');
  const packages = new Map();
  for (const [name, entry] of Object.entries(scope.files)) {
    if (!/^[a-z0-9][a-z0-9-]{0,63}$/.test(name) || !entry.files) throw Error('Unexpected baseline workspace entry: ' + name);
    const files = [];
    const visit = (node, prefix) => {
      for (const [child, value] of Object.entries(node.files || {})) {
        const relative = prefix ? prefix + '/' + child : child;
        if (child === 'node_modules' && value.files) continue;
        if (value.link) throw Error('Baseline workspace package contains a link: ' + name + '/' + relative);
        if (value.files) visit(value, relative); else files.push(relative);
      }
    };
    visit(entry, '');
    if (!files.includes('package.json')) throw Error('Baseline workspace package has no manifest: ' + name);
    packages.set(name, files.sort());
  }
  return packages;
}

const changedPaths = (repo, from, to) =>
  execFileSync('git', ['diff', '--name-only', from, to], { cwd: repo, encoding: 'utf8', maxBuffer: 16 * 1024 ** 2 }).split('\n').filter(Boolean);
// Only a change under runtime-api or types needs an overlay.
function overlayRequired(repo, from, to) {
  return changedPaths(repo, from, to).some(file => REBUILT.some(name => file.startsWith('packages/' + name + '/')));
}

function listFiles(directory, prefix = '') {
  if (!fs.existsSync(directory)) return [];
  const output = [];
  for (const entry of fs.readdirSync(directory, { withFileTypes: true })) {
    const relative = prefix ? prefix + '/' + entry.name : entry.name;
    if (entry.isSymbolicLink()) throw Error('Build output contains a link: ' + relative);
    if (entry.isDirectory()) output.push(...listFiles(path.join(directory, entry.name), relative));
    else if (entry.isFile()) output.push(relative);
  }
  return output;
}
const extension = name => (path.posix.basename(name).match(/\.[^.]+$/) || [''])[0];

// Rebuilt package: the installed file set is the template. Build output (dist/)
// comes from the clean build, everything else from tracked source, and files
// the native prebuild generates (untracked, outside dist/) from the baseline.
function rebuiltFiles({ repo, name, template, asar, from, to }) {
  const packageRoot = path.join(repo, 'packages', name);
  const tracked = new Set(execFileSync('git', ['ls-files', '--', 'packages/' + name], { cwd: repo, encoding: 'utf8', maxBuffer: 16 * 1024 ** 2 })
    .split('\n').filter(Boolean).map(file => file.slice(('packages/' + name + '/').length)));
  const built = new Set(listFiles(path.join(packageRoot, 'dist'), 'dist'));
  const changed = new Set(changedPaths(repo, from, to).filter(file => file.startsWith('packages/' + name + '/'))
    .map(file => file.slice(('packages/' + name + '/').length)));
  const installed = new Set(template);
  const files = new Map();
  for (const relative of template) {
    // Manifests stay the installed bytes (the verifier requires it); a manifest
    // change that matters at runtime is a native input in the classifier.
    if (relative === 'package.json') { files.set(relative, asar.read('node_modules/@aglit-ai/' + name + '/package.json')); continue; }
    if (relative.startsWith('dist/')) {
      const sources = ['.ts', '.tsx', '.mts', '.cts', '.js'].map(suffix => 'src/' + relative.slice('dist/'.length).replace(/\.[^./]+$/, suffix));
      const source = sources.find(candidate => tracked.has(candidate));
      if (!built.has(relative)) {
        // The native build directory keeps output of deleted sources; keep the
        // installed copy so the scope matches the installed one exactly.
        if (source) throw skip('file-set-changed', name + '/' + relative + ' was not emitted');
        files.set(relative, asar.read('node_modules/@aglit-ai/' + name + '/' + relative));
        continue;
      }
      const bytes = fs.readFileSync(path.join(packageRoot, relative));
      // Unchanged sources must compile to the installed bytes, or this build
      // does not reproduce the native one and cannot stand in for it.
      if (source && !changed.has(source) && !bytes.equals(asar.read('node_modules/@aglit-ai/' + name + '/' + relative)))
        throw skip('build-not-reproducible', name + '/' + relative);
      files.set(relative, bytes);
    } else if (tracked.has(relative)) {
      if (!fs.existsSync(path.join(packageRoot, relative))) throw skip('file-set-changed', name + '/' + relative + ' was removed');
      files.set(relative, fs.readFileSync(path.join(packageRoot, relative)));
    } else if (!changed.has(relative)) {
      files.set(relative, asar.read('node_modules/@aglit-ai/' + name + '/' + relative));
    } else throw skip('file-set-changed', name + '/' + relative);
  }
  // A file the installed package lacks ships only when this range added it (or
  // its source) beside installed files of the same directory and type. Files
  // that already existed at the baseline were left out by native packaging.
  const prefix = 'packages/' + name + '/';
  const addedInRange = new Set(execFileSync('git', ['diff', '--name-only', '--diff-filter=A', from, to, '--', prefix],
    { cwd: repo, encoding: 'utf8', maxBuffer: 16 * 1024 ** 2 }).split('\n').filter(Boolean).map(file => file.slice(prefix.length)));
  const shape = new Set(template.map(relative => path.posix.dirname(relative) + '|' + extension(relative)));
  const sourceOf = relative => ['.ts', '.tsx', '.mts', '.cts', '.js']
    .map(suffix => 'src/' + relative.slice('dist/'.length).replace(/\.[^./]+$/, suffix)).find(candidate => tracked.has(candidate));
  const added = [...built].filter(relative => addedInRange.has(sourceOf(relative)))
    .concat([...tracked].filter(relative => !relative.startsWith('src/') && !relative.startsWith('dist/') && addedInRange.has(relative)));
  // Leaving an added file out is only safe if nothing requires it, which this
  // cannot prove: anything outside the installed shape is a skip.
  for (const relative of added) {
    if (installed.has(relative)) continue;
    if (!shape.has(path.posix.dirname(relative) + '|' + extension(relative)) || !fs.existsSync(path.join(packageRoot, relative)))
      throw skip('file-set-changed', name + '/' + relative + ' is outside the installed package shape');
    files.set(relative, fs.readFileSync(path.join(packageRoot, relative)));
  }
  return files;
}

// Writes work/node_modules/@aglit-ai for packRuntimeRelease({ overlay: true }).
// Static @aglit-ai specifiers only: the retained supervisor/publisher entries must
// load workspace packages through static require('@aglit-ai/<name>') calls.
const workspaceRequires = text => [...text.matchAll(/(?:require\(|import\(|from\s)\s*['"]@aglit-ai\/([a-z0-9-]+)/g)].map(match => match[1]);
function writeOverlay({ repo, baselineRoot, work, from, to, entries }) {
  if (process.platform !== 'darwin') throw Error('Application overlays are Mac only');
  if (!Array.isArray(entries) || !entries.length) throw Error('Overlay requires the retained native entries');
  const asar = openAsar(baselineRoot);
  try {
    const scope = baselineScope(asar);
    if (!REBUILT.every(name => scope.has(name))) throw skip('scope-changed', 'runtime-api and types must be installed workspace packages');
    const destination = path.join(work, 'node_modules/@aglit-ai');
    if (fs.existsSync(path.join(work, 'node_modules'))) throw Error('Overlay destination already exists');
    const { safeName } = require('../../api/src/services/deploy/runtime-release.cjs');
    const summary = {}, changed = new Set(), requires = new Map(), folded = new Set();
    for (const [name, template] of scope) {
      const files = REBUILT.includes(name) && overlayRequired(repo, from, to)
        ? rebuiltFiles({ repo, name, template, asar, from, to })
        : new Map(template.map(relative => [relative, asar.read('node_modules/@aglit-ai/' + name + '/' + relative)]));
      const dependencies = new Set();
      for (const [relative, bytes] of files) {
        // The installed scope must pass the archive's own path rules, or this is native.
        const archived = 'node_modules/@aglit-ai/' + name + '/' + relative;
        try { safeName(archived); } catch { throw skip('unsafe-installed-file', archived); }
        if (folded.has(archived.toLowerCase())) throw skip('unsafe-installed-file', archived + ' collides by case');
        folded.add(archived.toLowerCase());
        const file = path.join(destination, name, relative);
        fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
        fs.writeFileSync(file, bytes, { flag: 'wx', mode: 0o644 });
        if (!template.includes(relative) || !bytes.equals(asar.read('node_modules/@aglit-ai/' + name + '/' + relative))) changed.add(name);
        if (/\.(?:c?js|mjs)$/.test(relative)) for (const dependency of workspaceRequires(bytes.toString('utf8'))) dependencies.add(dependency);
      }
      requires.set(name, dependencies);
      summary[name] = { files: files.size, changed: changed.has(name) };
    }
    // The retained supervisor/publisher must keep loading installed bytes only:
    // nothing they can reach in the scope may differ from the baseline.
    const reached = new Set(), queue = entries.flatMap(file => workspaceRequires(fs.readFileSync(file, 'utf8')));
    while (queue.length) {
      const name = queue.shift();
      if (reached.has(name)) continue;
      reached.add(name);
      queue.push(...(requires.get(name) || []));
    }
    const affected = [...reached].filter(name => changed.has(name));
    if (affected.length) throw skip('supervisor-closure-changed', affected.join(', '));
    return summary;
  } finally { asar.close(); }
}

// The installed main process resolves @aglit-ai/sdk to the sealed
// Resources/app.asar.unpacked copy (build-electron-main.js banner), so an
// update can never replace it. The SDK bundles types, crypto and
// public-api-client inline, so a change to any of them (types schemas
// included) is safe here only when this source's clean SDK build is byte
// identical to the installed one. Its build receipt names the source, and
// declarations are not packaged; both are left out.
function assertRetainedSdkUnchanged(repo, baselineRoot) {
  const built = path.join(repo, 'packages/sdk/dist');
  const installed = path.join(baselineRoot, 'node_modules/@aglit-ai/sdk/dist');
  const files = directory => listFiles(directory, 'dist').filter(relative => relative !== 'dist/release-build.json' && !relative.endsWith('.d.ts')).sort();
  // A missing build or installed copy is an error, never a skip: the lane fails visibly.
  if (!fs.existsSync(path.join(built, 'index.js'))) throw Error('Lane SDK build produced no dist/index.js');
  const ours = files(built), theirs = files(installed);
  if (!theirs.length) throw Error('Installed SDK has no dist files');
  const differs = ours.length !== theirs.length || ours.some((relative, index) => relative !== theirs[index]) ? ['file set']
    : ours.filter(relative => !fs.readFileSync(path.join(repo, 'packages/sdk', relative)).equals(fs.readFileSync(path.join(baselineRoot, 'node_modules/@aglit-ai/sdk', relative))));
  if (differs.length) throw skip('retained-sdk-changed', differs.slice(0, 4).join(', '));
  return { files: ours.length };
}

// Clean rebuild of the overlay packages' compiled output inside the lane checkout.
function cleanRebuiltOutput(repo) {
  for (const name of REBUILT) fs.rmSync(path.join(repo, 'packages', name, 'dist'), { recursive: true, force: true });
}

module.exports = { OVERLAY_MARKER, REBUILT, baselineSupportsOverlay, overlayRequired, writeOverlay, cleanRebuiltOutput, assertRetainedSdkUnchanged };
