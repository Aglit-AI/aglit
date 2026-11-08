import fs from 'node:fs';
import path from 'node:path';
import { createHash } from 'node:crypto';

export interface CodexMemoryHarness {
  command: string;
  reader: string;
  receiptPath: string;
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
/** Only adopt a verified owned artifact packaged beside the reviewed stock CLI. */
export function resolveCodexMemoryHarness(packageRoot: string): CodexMemoryHarness | null {
  const root = path.join(fs.realpathSync(packageRoot), 'aglit-native', process.platform + '-' + process.arch);
  const nativeRoot = root.split(path.sep).map(part => part.endsWith('.asar') ? part + '.unpacked' : part).join(path.sep);
  const receiptPath = path.join(root, 'receipt.json');
  if (!fs.existsSync(receiptPath)) return null;
  const receipt = JSON.parse(small(receiptPath));
  const release = JSON.parse(small(path.join(path.dirname(require.resolve('@aglit-ai/runtime-api/provider/codex-config')),
    'codex-release.json')));
  if (receipt.verifiedRetrieval !== true) return null;
  if (receipt.version !== 1 || receipt.nativeMemoryProtocol !== 1 ||
      receipt.platform !== process.platform || receipt.arch !== process.arch ||
      receipt.codexVersion !== release.version || receipt.revision !== release.revision ||
      !receipt.binaries || typeof receipt.binaries !== 'object')
    throw Error('Native memory harness has not passed retrieval verification');
  return { command: binary(nativeRoot, receipt.binaries.codex, 'codex'),
    reader: binary(nativeRoot, receipt.binaries['aglit-codex-memory-backend'], 'aglit-codex-memory-backend'), receiptPath };
}
