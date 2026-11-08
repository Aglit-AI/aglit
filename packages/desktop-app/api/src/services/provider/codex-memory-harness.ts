import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createHash } from 'node:crypto';

export interface CodexMemoryHarness {
  command: string;
  reader: string;
  standaloneCommand: string;
  receiptPath: string;
  sourceCommit: string;
  generation: string;
}
const hashes = new Map<string, string>();
const runtimePins = {
  darwin: { packageVersion: '0.166.0-darwin-arm64', archiveSha256: '181d2eda8addbeca0b689c996df207293947928bdd9c88a097837ae1c7e69ca5',
    provenanceSha256: '807d1969ae22415d8b0be7f1b151b056dee080ee54cba45e31b4075083f5f396', target: 'aarch64-apple-darwin' },
  win32: { packageVersion: '0.166.0-win32-x64', archiveSha256: '47d74aed875a3c01315f042152329ae09b0bd9d26a3285802d1c85aeadce083e',
    provenanceSha256: 'bed32b4c9d646c9a760f1f690ef75d928986ae43cbfb651bdb7c0fe3bc2af835', target: 'x86_64-pc-windows-msvc' },
};
function small(file: string) {
  const stat = fs.lstatSync(file);
  if (!stat.isFile() || stat.isSymbolicLink() || stat.size > 256 * 1024) throw Error('Invalid native memory receipt');
  return fs.readFileSync(file, 'utf8');
}
function object(value: unknown): Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw Error('Invalid native memory runtime manifest');
  return value as Record<string, unknown>;
}
function relativePath(value: string) {
  if (!value || value.length > 512 || /[\\:\x00-\x20\x7f]/.test(value) || value.split('/').some(part =>
    !part || part === '.' || part === '..' || /[. ]$/.test(part) || /^(?:CON|PRN|AUX|NUL|COM[1-9]|LPT[1-9])(?:\.|$)/i.test(part)))
    throw Error('Invalid native memory runtime path');
  return value;
}
function fileMetadata(value: unknown) {
  const entry = object(value);
  if (Object.keys(entry).some(key => !['sha256', 'bytes'].includes(key)) ||
      typeof entry.sha256 !== 'string' || !/^[a-f0-9]{64}$/.test(entry.sha256) ||
      !Number.isSafeInteger(entry.bytes) || (entry.bytes as number) < 0 || (entry.bytes as number) > 512 * 1024 * 1024)
    throw Error('Invalid native memory runtime file');
  return { sha256: entry.sha256, bytes: entry.bytes as number };
}
function checkedFile(root: string, relative: string, value: unknown) {
  const entry = fileMetadata(value), candidate = path.join(root, ...relativePath(relative).split('/'));
  const stat = fs.lstatSync(candidate);
  if (!stat.isFile() || stat.isSymbolicLink() || stat.size !== entry.bytes) throw Error('Native memory runtime changed');
  const cacheKey = [candidate, stat.dev, stat.ino, stat.size, stat.mtimeMs, stat.ctimeMs, entry.sha256].join(':');
  if (!hashes.has(cacheKey)) {
    const hash = createHash('sha256'), buffer = Buffer.allocUnsafe(1024 * 1024);
    const descriptor = fs.openSync(candidate, 'r');
    try {
      let bytes = 0;
      while (true) {
        const count = fs.readSync(descriptor, buffer, 0, buffer.length, null);
        if (!count) break;
        bytes += count;
        if (bytes > stat.size) throw Error('Native memory runtime changed');
        hash.update(buffer.subarray(0, count));
      }
      if (bytes !== stat.size) throw Error('Native memory runtime changed');
    } finally { fs.closeSync(descriptor); }
    const digest = hash.digest('hex');
    const after = fs.lstatSync(candidate);
    if (digest !== entry.sha256 || !after.isFile() || after.isSymbolicLink() || after.dev !== stat.dev ||
        after.ino !== stat.ino || after.size !== stat.size || after.mtimeMs !== stat.mtimeMs || after.ctimeMs !== stat.ctimeMs)
      throw Error('Native memory runtime changed');
    if (hashes.size >= 1024) hashes.clear();
    hashes.set(cacheKey, digest);
  }
  return candidate;
}
function expectedLauncher(): Buffer {
  // Exact bytes from scripts/codex/package-native-memory-runtime.py.
  return Buffer.from(process.platform === 'win32' ? "@echo off\r\nsetlocal\r\nif not defined AGLIT_CODEX_MEMORY_DESCRIPTOR if exist \"%~dp0..\\..\\native-memory-backend.json\" set \"AGLIT_CODEX_MEMORY_DESCRIPTOR=%~dp0..\\..\\native-memory-backend.json\"\r\nif \"%~1\"==\"memories\" goto native_memory_admin\r\nif \"%~1\"==\"--share-global-memories\" goto native_memory_admin\r\nif \"%~1\"==\"--validate-memory-harness\" goto native_memory_admin\r\n\"%~dp0bin\\codex.exe\" -c features.memories=true -c memories.generate_memories=true -c memories.use_memories=true -c memories.dedicated_tools=true %*\r\nexit /b %errorlevel%\r\n:native_memory_admin\r\n\"%~dp0bin\\codex.exe\" %*\r\nexit /b %errorlevel%\r\n" : "#!/bin/sh\nset -eu\nbase=$(CDPATH= cd -- \"$(dirname -- \"$0\")\" && pwd -P)\nif [ -z \"${AGLIT_CODEX_MEMORY_DESCRIPTOR:-}\" ] && [ -f \"$base/../../native-memory-backend.json\" ]; then\n  AGLIT_CODEX_MEMORY_DESCRIPTOR=\"$base/../../native-memory-backend.json\"\n  export AGLIT_CODEX_MEMORY_DESCRIPTOR\nfi\ncase \"${1:-}\" in\n  memories|--share-global-memories|--validate-memory-harness) exec \"$base/bin/codex\" \"$@\" ;;\nesac\nexec \"$base/bin/codex\" -c features.memories=true -c memories.generate_memories=true -c memories.use_memories=true -c memories.dedicated_tools=true \"$@\"\n", 'utf8');
}
function runtimeClosure(root: string, receipt: Record<string, any>) {
  const windows = process.platform === 'win32', suffix = windows ? '.exe' : '';
  if (receipt.runtimeClosure !== 1 || !/^[a-f0-9]{40}$/.test(receipt.compiledSourceCommit) ||
      (receipt.repackedFrom !== undefined && !/^[a-f0-9]{24}$/.test(receipt.repackedFrom)))
    throw Error('Complete native memory runtime required');
  const pins = process.platform === 'darwin' && process.arch === 'arm64' ? runtimePins.darwin
    : windows && process.arch === 'x64' ? runtimePins.win32 : null;
  if (!pins) throw Error('Unsupported native memory runtime platform');
  const provenance = object(receipt.runtimeProvenance);
  if (Object.keys(provenance).some(key => !['version', 'packageVersion', 'archiveSha256', 'provenanceSha256'].includes(key)) ||
      provenance.version !== 1 || provenance.packageVersion !== pins.packageVersion ||
      provenance.archiveSha256 !== pins.archiveSha256 || provenance.provenanceSha256 !== pins.provenanceSha256)
    throw Error('Unrecognized native memory runtime provenance');
  const manifest = object(receipt.runtimeFiles), names = Object.keys(manifest);
  if (!names.length || names.length > 512) throw Error('Native memory runtime manifest exceeds bounds');
  const standalone = windows ? 'aglit-codex.cmd' : 'aglit-codex';
  const binaryPaths = { codex: 'bin/codex' + suffix, 'aglit-codex-memory-backend': 'bin/aglit-codex-memory-backend' + suffix,
    'aglit-codex': standalone };
  const required = [...Object.values(binaryPaths), 'bin/codex-code-mode-host' + suffix, 'codex-package.json', 'codex-path/rg' + suffix,
    ...(windows ? ['codex-resources/codex-command-runner.exe', 'codex-resources/codex-windows-sandbox-setup.exe'] : [])];
  if (required.some(name => !Object.prototype.hasOwnProperty.call(manifest, name))) throw Error('Incomplete native memory runtime');
  const directories = new Set<string>(), expected = new Set(names);
  let total = 0;
  for (const name of names) {
    relativePath(name);
    if (!required.includes(name) && !name.startsWith('codex-resources/') && !name.startsWith('codex-path/'))
      throw Error('Unrecognized native memory runtime file');
    total += fileMetadata(manifest[name]).bytes;
    if (total > 1024 * 1024 * 1024) throw Error('Native memory runtime exceeds bounds');
    const parts = name.split('/');
    if (parts.length > 16) throw Error('Native memory runtime path exceeds bounds');
    for (let index = 1; index < parts.length; index++) directories.add(parts.slice(0, index).join('/'));
  }
  let visited = 0;
  function visit(relative: string) {
    const directory = path.join(root, ...relative.split('/').filter(Boolean));
    const directoryStat = fs.lstatSync(directory);
    const physical = fs.realpathSync(directory);
    if (!directoryStat.isDirectory() || directoryStat.isSymbolicLink() ||
        (windows ? physical.toLowerCase() !== directory.toLowerCase() : physical !== directory))
      throw Error('Original native memory runtime directories required');
    for (const entry of fs.readdirSync(directory, { withFileTypes: true })) {
      const name = relative ? relative + '/' + entry.name : entry.name;
      relativePath(name);
      if (++visited > 1024 || entry.isSymbolicLink()) throw Error('Native memory runtime contains unexpected entries');
      if (entry.isDirectory()) {
        if (!directories.has(name)) throw Error('Native memory runtime contains an extra directory');
        visit(name);
      } else if (entry.isFile()) {
        if (name === 'receipt.json') continue;
        if (!expected.delete(name)) throw Error('Native memory runtime contains an extra file');
        checkedFile(root, name, manifest[name]);
      } else throw Error('Native memory runtime contains a special file');
    }
  }
  visit('');
  if (expected.size) throw Error('Native memory runtime is incomplete');
  const binaries = object(receipt.binaries);
  if (Object.keys(binaries).length !== 3 || Object.keys(binaries).some(name => !Object.prototype.hasOwnProperty.call(binaryPaths, name)))
    throw Error('Invalid native memory binaries');
  const result: Record<string, string> = {};
  for (const [name, relative] of Object.entries(binaryPaths)) {
    const declared = object(binaries[name]);
    if (declared.file !== relative || Object.keys(declared).some(key => !['file', 'sha256', 'bytes'].includes(key)))
      throw Error('Invalid native memory binary path');
    const metadata = fileMetadata({ sha256: declared.sha256, bytes: declared.bytes });
    const expectedMetadata = fileMetadata(manifest[relative]);
    if (metadata.sha256 !== expectedMetadata.sha256 || metadata.bytes !== expectedMetadata.bytes)
      throw Error('Native memory binary manifest changed');
    result[name] = path.join(root, ...relative.split('/'));
  }
  if (!fs.readFileSync(result['aglit-codex']).equals(expectedLauncher())) throw Error('Native memory launcher changed');
  const layout = JSON.parse(small(path.join(root, 'codex-package.json')));
  if (layout.layoutVersion !== 1 || layout.version !== '0.166.0' || layout.target !== pins.target || layout.variant !== 'codex' ||
      layout.entrypoint !== 'bin/codex' + suffix || layout.resourcesDir !== 'codex-resources' || layout.pathDir !== 'codex-path')
    throw Error('Native memory package layout changed');
  return result;
}
function directoryHarness(directory: string, requireRetrievalProof: boolean): CodexMemoryHarness | null {
  const declared = path.resolve(directory);
  const stat = fs.lstatSync(declared);
  const root = fs.realpathSync(declared);
  const normalize = (value: string) => process.platform === 'win32' ? value.toLowerCase() : value;
  if (!stat.isDirectory() || stat.isSymbolicLink() || normalize(root) !== normalize(declared))
    throw Error('Original native artifact directory required');
  const receiptPath = path.join(root, 'receipt.json');
  const receipt = JSON.parse(small(receiptPath));
  const release = JSON.parse(small(path.join(path.dirname(require.resolve('@aglit-ai/runtime-api/provider/codex-config')),
    'codex-release.json')));
  if (receipt.version !== 1 || receipt.nativeMemoryProtocol !== 1 || receipt.distribution !== 'development' ||
      receipt.platform !== process.platform || receipt.arch !== process.arch ||
      receipt.codexVersion !== release.version || receipt.revision !== release.revision ||
      !/^[a-f0-9]{40}$/.test(receipt.sourceCommit) || !/^[a-f0-9]{24}$/.test(receipt.generation))
    throw Error('Invalid owned native memory harness receipt');
  const binaries = runtimeClosure(root, receipt);
  const harness = { command: binaries.codex, reader: binaries['aglit-codex-memory-backend'],
    standaloneCommand: binaries['aglit-codex'], receiptPath, sourceCommit: receipt.sourceCommit, generation: receipt.generation };
  return requireRetrievalProof && (receipt.verifiedRetrieval !== true || receipt.nativeMemoryWorkflow !== 2) ? null : harness;
}

/** Profile-owned Dev generations never mutate signed bundles or shared stock packages. */
export function resolveCodexMemoryHarness(profile: string): CodexMemoryHarness | null {
  const root = path.join(fs.realpathSync(profile), 'native-codex-memory-harness');
  const selector = path.join(root, 'current.json');
  if (!fs.existsSync(selector)) return null;
  const slot = fs.lstatSync(root);
  if (!slot.isDirectory() || slot.isSymbolicLink()) throw Error('Original profile-owned native slot required');
  const selection = JSON.parse(small(selector));
  if (!selection || Object.keys(selection).some(key => !['version', 'generation', 'sourceCommit'].includes(key)) ||
      selection.version !== 1 || !/^[a-f0-9]{24}$/.test(selection.generation) ||
      !/^[a-f0-9]{40}$/.test(selection.sourceCommit)) throw Error('Invalid native memory generation selector');
  const harness = directoryHarness(path.join(root, selection.generation), true);
  if (harness && (harness.generation !== selection.generation || harness.sourceCommit !== selection.sourceCommit))
    throw Error('Native memory source selection changed');
  return harness;
}
interface Validation {
  ownerId: string; sessionId: string | null; expiresAt: number;
  directory: string; receiptSha256: string;
}
const validations = new Map<string, Validation>();
/** Explicit owner-private IPC action, never a model or remote API operation. */
export function beginCodexMemoryHarnessValidation(profile: string, ownerId: string, sessionId: string | null,
  artifactDirectory: string): void {
  const directory = fs.realpathSync(artifactDirectory);
  const pipeline = path.join(os.homedir(), '.aglit-ai', 'pipelines');
  const relative = path.relative(pipeline, directory);
  if (!relative || relative.startsWith('..') || path.isAbsolute(relative))
    throw Error('Owned pipeline native artifact required for validation');
  const harness = directoryHarness(directory, false);
  if (!harness || !ownerId) throw Error('Owned native memory artifact unavailable');
  validations.set(fs.realpathSync(profile), { ownerId, sessionId, directory, expiresAt: Date.now() + 10 * 60 * 1000,
    receiptSha256: createHash('sha256').update(small(harness.receiptPath)).digest('hex') });
}
/** A draft grant is reader-only, hash-bound, short lived and rechecked per request. */
export function readCodexMemoryValidationHarness(profile: string, ownerId: string, sessionId: string | null) {
  const key = fs.realpathSync(profile);
  const validation = validations.get(key);
  if (!validation) return null;
  if (validation.ownerId !== ownerId || validation.sessionId !== sessionId || validation.expiresAt <= Date.now()) {
    validations.delete(key); return null;
  }
  const receipt = path.join(validation.directory, 'receipt.json');
  if (createHash('sha256').update(small(receipt)).digest('hex') !== validation.receiptSha256) {
    validations.delete(key); throw Error('Native validation artifact changed');
  }
  return directoryHarness(validation.directory, false);
}
export function revokeCodexMemoryHarnessValidation(profile: string) {
  validations.delete(fs.realpathSync(profile));
}
