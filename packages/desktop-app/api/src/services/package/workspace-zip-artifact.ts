import { constants, promises as fs } from 'fs';
import * as path from 'path';
import { inflateRawSync } from 'zlib';
import AdmZip from 'adm-zip';

const MAX_ENTRIES = 10_000;
const MAX_FILE_BYTES = 64 * 1024 * 1024;
const MAX_EXPANDED_BYTES = 256 * 1024 * 1024;
const RESOURCE_DIRECTORIES = new Set([
  'agents',
  'tasks',
  'tools',
  'skills',
  'widgets',
  'browsers',
  'terminals',
  'desktop-apps',
  'assets',
  'branding',
  'scripts',
]);
const RESOURCE_EXTENSIONS = new Set([
  '.json',
  '.yaml',
  '.yml',
  '.toml',
  '.xml',
  '.csv',
  '.txt',
  '.md',
  '.html',
  '.css',
  '.js',
  '.cjs',
  '.mjs',
  '.ts',
  '.py',
  '.sh',
  '.ps1',
  '.png',
  '.jpg',
  '.jpeg',
  '.gif',
  '.webp',
  '.avif',
  '.svg',
  '.ico',
  '.icns',
  '.bmp',
  '.woff',
  '.woff2',
  '.ttf',
  '.otf',
  '.mp4',
  '.webm',
  '.mov',
  '.mp3',
  '.wav',
  '.ogg',
  '.m4a',
  '.pdf',
  '.fbx',
  '.glb',
  '.gltf',
  '.obj',
  '.mtl',
  '.bin',
  '.wasm',
]);
const PRIVATE_NAMES = new Set([
  'auth.json',
  'credentials.json',
  'sdk-ipc.json',
  'app-rsa-key.pem',
  'cookies',
  'login data',
  'id_rsa',
  'id_dsa',
  'id_ecdsa',
  'id_ed25519',
  'known_hosts',
  'authorized_keys',
  'node_modules',
  'package-lock.json',
  'pnpm-lock.yaml',
]);
const PRIVATE_EXTENSION =
  /\.(?:pem|key|pfx|p12|keychain|keychain-db|sql|sqlite|sqlite3|db|bak|backup|old|orig|swp|zip|tar|gz|tgz|bz2|xz|7z|rar|dmg|asar)$/i;
const PRIVATE_KEY = /-----BEGIN (?:[A-Z0-9 ]+ )?PRIVATE KEY-----/;
// Recognizable credential formats only: do not treat generic variable names or
// placeholder examples as secrets. No matched content is ever included in errors.
const CREDENTIAL_SIGNATURES = [
  /\bgh[pousr]_[A-Za-z0-9]{30,}\b/g,
  /\bgithub_pat_[A-Za-z0-9_]{50,}\b/g,
  /\bsk-(?:proj-|svcacct-)?[A-Za-z0-9_-]{32,}\b/g,
  /\b(?:sk|rk)_live_[A-Za-z0-9]{20,}\b/g,
  /\bAKIA[A-Z0-9]{16}\b/g,
  /\bxox[baprs]-[A-Za-z0-9-]{24,}\b/g,
  /\bya29\.[A-Za-z0-9_-]{30,}\b/g,
];

function invalid(name: string, reason: string): never {
  throw new Error(
    `Workspace ZIP rejected ${JSON.stringify(name)}: ${reason}. Remove private state and export declared resources only.`
  );
}

function segments(name: string): string[] {
  const parts = name.replace(/\/$/, '').split('/');
  if (
    !name ||
    name.startsWith('/') ||
    /[\\:\x00-\x1f\x7f]/.test(name) ||
    parts.some(
      (part) =>
        !part ||
        part === '.' ||
        part === '..' ||
        /[. ]$/.test(part) ||
        /^(?:con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)/i.test(part)
    )
  ) {
    invalid(name, 'unsafe path');
  }
  if (
    parts.some(
      (part) =>
        part.startsWith('.') ||
        PRIVATE_NAMES.has(part.toLowerCase()) ||
        PRIVATE_EXTENSION.test(part) ||
        /(?:^|[-_.])(?:backup|credentials|secrets)(?:[-_.]|$)/i.test(part)
    )
  ) {
    invalid(name, 'private state, backup, or nested archive');
  }
  return parts;
}

function assertResource(name: string, directory: boolean): void {
  const parts = segments(name);
  if (parts.length === 1 && parts[0] === 'metadata.json' && !directory) return;
  if (!RESOURCE_DIRECTORIES.has(parts[0]) || (parts.length === 1 && !directory)) {
    invalid(name, 'not a declared workspace resource');
  }
  if (!directory && !RESOURCE_EXTENSIONS.has(path.posix.extname(name).toLowerCase())) {
    invalid(name, 'unsupported resource type');
  }
}

function assertContent(name: string, data: Buffer): void {
  if (data.length > MAX_FILE_BYTES) invalid(name, 'file exceeds 64 MiB');
  const text = data.toString('latin1');
  if (PRIVATE_KEY.test(text)) invalid(name, 'private key material');
  for (const signature of CREDENTIAL_SIGNATURES) {
    for (const match of text.matchAll(signature)) {
      // Obvious documentation placeholders are harmless; realistic token-shaped
      // values are rejected even in renamed text, JSON, or binary resources.
      const candidate = match[0];
      if (
        !/(?:example|placeholder|changeme|your[_-]|redacted)/i.test(candidate) &&
        !/(.)\1{15,}/.test(candidate)
      ) {
        invalid(name, 'credential token material');
      }
    }
  }
}

async function readRegularFile(filename: string, archiveName: string): Promise<Buffer> {
  const initial = await fs.lstat(filename);
  if (!initial.isFile() || initial.isSymbolicLink()) invalid(archiveName, 'not a regular file');
  if (initial.size > MAX_FILE_BYTES) invalid(archiveName, 'file exceeds 64 MiB');
  const file = await fs.open(filename, constants.O_RDONLY | (constants.O_NOFOLLOW || 0));
  try {
    const opened = await file.stat();
    if (!opened.isFile() || opened.ino !== initial.ino || opened.dev !== initial.dev) {
      invalid(archiveName, 'file changed during validation');
    }
    const data = await file.readFile();
    assertContent(archiveName, data);
    return data;
  } finally {
    await file.close();
  }
}

export async function createRemotePackageArtifactZip(options: {
  packageRoot: string;
  defaultsRoot: string;
}): Promise<Buffer> {
  const zip = new AdmZip();
  const root = path.resolve(options.defaultsRoot);
  const rootStat = await fs.lstat(root);
  if (!rootStat.isDirectory() || rootStat.isSymbolicLink())
    invalid('defaults', 'not a regular directory');
  const canonicalRoot = await fs.realpath(root);
  let total = 0;
  let count = 0;
  const seen = new Set<string>();
  const add = async (filename: string, name: string) => {
    const data = await readRegularFile(filename, name);
    total += data.length;
    if (total > MAX_EXPANDED_BYTES) invalid(name, 'resources exceed 256 MiB');
    zip.addFile(name, data);
  };
  const walk = async (directory: string, prefix: string) => {
    for (const entry of await fs.readdir(directory, { withFileTypes: true })) {
      // Direct-layout caches place this service-owned marker beside metadata.
      // Never inspect or distribute it; all other private state remains rejected.
      if (!prefix && entry.name === '.ready') continue;
      const relative = prefix ? `${prefix}/${entry.name}` : entry.name;
      if (++count > MAX_ENTRIES) invalid(relative, 'entry count exceeds 10000');
      const folded = relative.toLowerCase();
      if (seen.has(folded)) invalid(relative, 'case-insensitive path collision');
      seen.add(folded);
      const filename = path.join(directory, entry.name);
      const stat = await fs.lstat(filename);
      if (stat.isSymbolicLink() || (!stat.isFile() && !stat.isDirectory()))
        invalid(relative, 'links and special files are forbidden');
      const real = await fs.realpath(filename);
      if (!real.startsWith(`${canonicalRoot}${path.sep}`))
        invalid(relative, 'path leaves defaults');
      assertResource(relative, stat.isDirectory());
      if (stat.isDirectory()) await walk(filename, relative);
      else await add(filename, `defaults/${relative}`);
    }
  };
  const packageJson = path.resolve(options.packageRoot, 'package.json');
  try {
    await fs.lstat(packageJson);
    await add(packageJson, 'package.json');
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
  }
  await walk(root, '');
  return zip.toBuffer();
}

/** Validate the complete archive before writing even its first entry. */
export async function extractWorkspaceZip(zipBuffer: Buffer, targetDir: string): Promise<void> {
  const entries = new AdmZip(zipBuffer).getEntries();
  if (!entries.length || entries.length > MAX_ENTRIES) invalid('archive', 'invalid entry count');
  const seen = new Set<string>();
  const metadata = entries.filter(
    (entry) => !entry.isDirectory && /(?:^|\/)metadata\.json$/.test(entry.entryName)
  );
  const canonicalRoot =
    metadata.find((entry) => entry.entryName === 'defaults/metadata.json') ||
    metadata.find((entry) => entry.entryName === 'metadata.json');
  const roots = canonicalRoot
    ? [canonicalRoot.entryName.slice(0, -'metadata.json'.length)]
    : metadata
        .map((entry) => entry.entryName.slice(0, -'metadata.json'.length))
        .filter((prefix) => /^[^/]+\/(?:defaults\/)?$/.test(prefix));
  if (roots.length !== 1) invalid('archive', 'expected one workspace metadata root');
  const defaultsPrefix = roots[0];
  const packagePrefix = defaultsPrefix.replace(/defaults\/$/, '');
  let total = 0;
  let actualTotal = 0;
  const validated: Array<{ name: string; data: Buffer }> = [];
  for (const entry of entries) {
    const name = entry.entryName.replace(/\/$/, '');
    segments(entry.entryName);
    const key = name.toLowerCase();
    if (seen.has(key)) invalid(name, 'case-insensitive path collision');
    seen.add(key);
    const mode = (entry.header.attr >>> 16) & 0xf000;
    if (mode && mode !== 0x8000 && mode !== 0x4000)
      invalid(name, 'links and special files are forbidden');
    if (
      entry.isDirectory &&
      (defaultsPrefix.startsWith(`${name}/`) || packagePrefix === `${name}/`)
    )
      continue;
    if (name === `${packagePrefix}package.json` && !entry.isDirectory) {
      // Package descriptor is the only distributable file outside defaults.
    } else if (name.startsWith(defaultsPrefix)) {
      assertResource(name.slice(defaultsPrefix.length), entry.isDirectory);
    } else {
      invalid(name, 'path is outside declared workspace resources');
    }
    if (entry.isDirectory) continue;
    if (entry.header.size > MAX_FILE_BYTES) invalid(name, 'file exceeds 64 MiB');
    total += entry.header.size;
    if (total > MAX_EXPANDED_BYTES) invalid(name, 'expanded archive exceeds 256 MiB');
    let data: Buffer;
    if (entry.header.size === 0) {
      // adm-zip only sets maxOutputLength for positive declared sizes. Handle
      // empty entries ourselves so a forged zero cannot disable its inflate cap.
      const compressed = entry.getCompressedData();
      if (
        entry.header.encrypted ||
        compressed.length !== entry.header.compressedSize ||
        entry.header.crc !== 0
      )
        invalid(name, 'invalid empty entry');
      if (entry.header.method === 0) {
        data = compressed;
      } else if (entry.header.method === 8) {
        try {
          // zlib requires a positive limit. Any emitted byte is still rejected below.
          data = inflateRawSync(compressed, { maxOutputLength: 1 });
        } catch {
          invalid(name, 'invalid empty compressed entry');
        }
      } else {
        invalid(name, 'unsupported empty entry compression');
      }
    } else {
      data = entry.getData();
    }
    if (data.length !== entry.header.size) invalid(name, 'invalid expanded size');
    if (data.length > MAX_FILE_BYTES) invalid(name, 'file exceeds 64 MiB');
    actualTotal += data.length;
    if (actualTotal > MAX_EXPANDED_BYTES) invalid(name, 'expanded archive exceeds 256 MiB');
    assertContent(name, data);
    validated.push({ name, data });
  }
  const root = path.resolve(targetDir);
  // Caller supplies a fresh private temporary directory; never extract into an existing tree.
  await fs.mkdir(root, { recursive: false, mode: 0o700 });
  for (const entry of validated) {
    const destination = path.resolve(root, entry.name);
    if (!destination.startsWith(`${root}${path.sep}`))
      invalid(entry.name, 'path leaves extraction root');
    await fs.mkdir(path.dirname(destination), { recursive: true });
    await fs.writeFile(destination, entry.data, { flag: 'wx', mode: 0o600 });
  }
}
