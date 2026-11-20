#!/usr/bin/env node
// Bundle the existing engine for the phone's trusted WebView. Only OS adapters
// change; documents, exclusions, recovery and the exchange protocol stay shared.
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { execFileSync } = require('node:child_process');
const { createRequire } = require('node:module');
const root = path.resolve(__dirname, '../..');
const uiRoot = path.join(root, 'packages/runtime-ui');
const requireUI = createRequire(path.join(uiRoot, 'package.json'));
const esbuild = requireUI('esbuild');
const core = path.join(root, 'packages/desktop-app/api/src/services/devices/folder-sync-core.cjs');
const output = path.join(root, 'packages/runtime-ui/src/generated/mobile-folder-sync-engine.js');
const lines = [
  ["const fs = require('node:fs/promises');", ''], ["const path = require('node:path');", ''],
  ["const os = require('node:os');", ''], ["const crypto = require('node:crypto');", ''],
  ["const {deflateRawSync,inflateRawSync}=require('node:zlib');", 'const {deflateRawSync,inflateRawSync}=zlib;'],
  ["const flags = require('node:fs').constants;", 'const flags = {O_RDONLY:0,O_NOFOLLOW:0};'],
  ["const { O_RDONLY, O_NOFOLLOW } = require('node:fs').constants;", 'const O_RDONLY = 0, O_NOFOLLOW = 0;'],
  ["require('node:fs').watch(root,", 'unavailableWatch(root,'],
  ['module.exports={FolderSyncCore,BLOCK,hash,ignored,relative};', 'return {FolderSyncCore,BLOCK,hash,ignored,relative};'],
];
function licenses() {
  const packages = { 'assert/build/internal/util/comparisons': ['assert', '2.1.0'], '@automerge/automerge': ['@automerge/automerge', '3.5.0'], '@ungap/structured-clone/package.json': ['@ungap/structured-clone', '1.3.1'], 'buffer/': ['buffer', '5.7.1'], '@noble/hashes/sha256': ['@noble/hashes', '1.8.0'], fflate: ['fflate', '0.8.3'], 'base64-js': ['base64-js', '1.5.1'], ieee754: ['ieee754', '1.2.1'] };
  return Object.entries(packages).map(([module, [name, version]]) => {
    const resolver = ['base64-js', 'ieee754'].includes(module) ? createRequire(requireUI.resolve('buffer/')) : requireUI;
    let directory = path.dirname(resolver.resolve(module));
    while (!fs.existsSync(path.join(directory, 'package.json'))) directory = path.dirname(directory);
    const metadata = JSON.parse(fs.readFileSync(path.join(directory, 'package.json'), 'utf8'));
    if (metadata.name !== name || metadata.version !== version) throw Error('Install locked phone-sync dependency: ' + name + '@' + version);
    const file = ['LICENSE', 'LICENSE.txt', 'LICENSE.md'].map(name => path.join(directory, name)).find(file => fs.existsSync(file));
    if (!file) throw Error('Missing bundled license: ' + name);
    return name + '@' + version + '\n' + fs.readFileSync(file, 'utf8');
  }).join('\n\n');
}
async function main({ quiet = false } = {}) {
  const selection = process.argv.indexOf('--core-ref');
  const revision = selection < 0 ? null : process.argv[selection + 1];
  if (selection >= 0 && !/^[a-f0-9]{40}$/.test(revision || '')) throw Error('Use a full immutable commit ID with --core-ref');
  // A shared checkout may contain another owner's unfinished engine edits.
  // An explicit base plus this task's document/adapters is a reviewable input.
  let source = revision ? execFileSync('git', ['show', revision + ':packages/desktop-app/api/src/services/devices/folder-sync-core.cjs'], { cwd: root, encoding: 'utf8' }) : fs.readFileSync(core, 'utf8');
  // Preserve the current shared equality and conflict semantics when adapting
  // the native engine. The error class is compiled from its canonical source.
  const utilityImport = [
    "const { isDeepStrictEqual } = require('node:util');",
    "const { promisify, isDeepStrictEqual } = require('node:util');",
    "const { promisify } = require('node:util');",
  ].find(declaration => source.includes(declaration));
  if (!utilityImport) throw Error('Shared sync utility adapter boundary changed');
  source = source.replace(utilityImport, '').replace("const execFile = promisify(require('node:child_process').execFile);", '');
  const conflictImport = "const {AglitDriveReplicaSourceConflict}=require('./aglit-project-drive.cjs');";
  let conflictSource = '';
  if (source.includes(conflictImport)) {
    const ts = requireUI('typescript');
    const driveFile = path.join(path.dirname(core), 'aglit-project-drive.cjs');
    const tree = ts.createSourceFile(driveFile, fs.readFileSync(driveFile, 'utf8'), ts.ScriptTarget.Latest, true, ts.ScriptKind.JS);
    const declaration = tree.statements.find(node => ts.isClassDeclaration(node) && node.name?.text === 'AglitDriveReplicaSourceConflict');
    if (!declaration) throw Error('Shared replica conflict class unavailable');
    conflictSource = declaration.getText(tree);
    source = source.replace(conflictImport, conflictSource);
  }
  const sourceHash = crypto.createHash('sha256').update(source).update(conflictSource).update(fs.readFileSync(path.join(path.dirname(core), 'folder-sync-document.cjs'))).update(fs.readFileSync(path.join(__dirname, 'folder-sync-browser/adapters.mjs'))).update(fs.readFileSync(path.join(__dirname, 'folder-sync-browser/crypto.cjs'))).update(fs.readFileSync(path.join(__dirname, 'folder-sync-browser/globals.mjs'))).update(fs.readFileSync(path.join(__dirname, 'folder-sync-browser/entry.mjs'))).digest('hex');
  for (const [from, to] of lines) {
    if (from.startsWith('const { O_RDONLY, O_NOFOLLOW }') && !source.includes('async function streamRegular(')) continue;
    if (!source.includes(from)) throw Error('Shared sync adapter boundary changed: ' + from);
    source = source.replace(from, to);
  }
  source = source.replace("const {serialize, deserialize} = require('node:v8');", 'const {serialize, deserialize} = checkpoint;');
  source = source.replace('members=context.document.members();', 'members=[];'); // Only the authenticated viewer connection is dialable from a phone.
  source = source.replace("const {folderSyncRoot}=require('./folder-sync-storage.cjs');", "const folderSyncRoot=()=>'/desktop-only-sync';");
  source = 'import {isDeepStrictEqual} from '+JSON.stringify(requireUI.resolve('assert/build/internal/util/comparisons'))+';\nexport function createFolderSyncCore({fs,path,os,crypto,zlib,execFile,Buffer,checkpoint}){\nconst unavailableWatch=()=>{throw Error("Native watch is unavailable in this renderer")};\n' + source + '\n}';
  const result = await esbuild.build({ entryPoints: [path.join(__dirname, 'folder-sync-browser/entry.mjs')], bundle: true, write: false,
    format: 'esm', platform: 'browser', target: 'safari16', minify: true, legalComments: 'eof',
    inject: [path.join(__dirname, 'folder-sync-browser/globals.mjs')],
    define: { 'process.platform': '"win32"', 'process.getuid': 'undefined', 'process.env': '{}' },
    plugins: [{ name: 'shared-folder-sync', setup(build) {
      build.onResolve({ filter: /^(?:buffer\/|@noble\/hashes\/sha256|fflate|@automerge\/automerge|@ungap\/structured-clone)$/ }, args => {
        if (args.pluginData?.phoneDependency) return;
        return build.resolve(args.path, { kind: args.kind, resolveDir: uiRoot, pluginData: { phoneDependency: true } });
      });
      build.onResolve({ filter: /^aglit-shared-folder-sync-core$/ }, () => ({ path: core, namespace: 'shared-sync' }));
      build.onLoad({ filter: /.*/, namespace: 'shared-sync' }, () => ({ contents: source, resolveDir: path.dirname(core), loader: 'js' }));
      build.onResolve({ filter: /^node:crypto$/ }, () => ({ path: path.join(__dirname, 'folder-sync-browser/crypto.cjs') }));
    } }],
  });
  fs.mkdirSync(path.dirname(output), { recursive: true });
  const generated = '// Generated by scripts/mobile/build-folder-sync-browser.cjs; shared source SHA-256 ' + sourceHash + '.\n' + result.outputFiles[0].text + '\n/* Bundled licenses\n' + licenses().replaceAll('*/', '* /') + '\n*/\n';
  if (!fs.existsSync(output) || fs.readFileSync(output, 'utf8') !== generated) fs.writeFileSync(output, generated);
  if (!quiet) console.log(JSON.stringify({ output, bytes: result.outputFiles[0].contents.length }));
}
module.exports = { buildMobileFolderSync: main };
if (require.main === module) main().catch(error => { console.error(error); process.exitCode = 1; });
