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
function small(file: string) {
  const stat = fs.lstatSync(file);
  if (!stat.isFile() || stat.isSymbolicLink() || stat.size > 65536) throw Error('Invalid native memory receipt');
  return fs.readFileSync(file, 'utf8');
}
function binary(root: string, value: unknown, name: string) {
  if (!value || typeof value !== 'object') throw Error('Invalid native memory artifact');
  const artifact = value as Record<string, unknown>;
  const filename = name + (process.platform === 'win32' ? '.exe' : '');
  if (artifact.file !== filename || typeof artifact.sha256 !== 'string' ||
      !/^[a-f0-9]{64}$/.test(artifact.sha256)) throw Error('Invalid native memory artifact');
  const candidate = path.join(root, filename);
  const stat = fs.lstatSync(candidate);
  if (!stat.isFile() || stat.isSymbolicLink() || stat.size !== artifact.bytes || stat.size > 512 * 1024 * 1024)
    throw Error('Native memory artifact changed');
  const cacheKey = [candidate, stat.dev, stat.ino, stat.size, stat.mtimeMs, artifact.sha256].join(':');
  if (!hashes.has(cacheKey)) {
    const digest = createHash('sha256').update(fs.readFileSync(candidate)).digest('hex');
    if (digest !== artifact.sha256) throw Error('Native memory artifact changed');
    if (hashes.size > 16) hashes.clear();
    hashes.set(cacheKey, digest);
  }
  return candidate;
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
      !/^[a-f0-9]{40}$/.test(receipt.sourceCommit) || !/^[a-f0-9]{24}$/.test(receipt.generation) ||
      !receipt.binaries || typeof receipt.binaries !== 'object') throw Error('Invalid owned native memory harness receipt');
  const harness = { command: binary(root, receipt.binaries.codex, 'codex'),
    reader: binary(root, receipt.binaries['aglit-codex-memory-backend'], 'aglit-codex-memory-backend'),
    standaloneCommand: binary(root, receipt.binaries['aglit-codex'], 'aglit-codex'),
    receiptPath, sourceCommit: receipt.sourceCommit, generation: receipt.generation };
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
