import * as crypto from 'crypto';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { execFileSync, spawn } from 'child_process';

export const getManagedChromeExtensionMacPolicyPath = (
  username = process.env.USER?.trim() || os.userInfo().username
): string => path.join('/Library/Managed Preferences', username, 'com.google.Chrome.plist');

export type ManagedChromeExtensionMetadata = {
  extensionId: string;
  version: string;
  sourceHash: string;
  generatedAt: string;
};

export type ManagedChromeExtensionPaths = {
  root: string;
  key: string;
  crx: string;
  updateManifest: string;
  metadata: string;
  unpacked: string;
};

const extensionIdAlphabet = 'abcdefghijklmnop';

export const deriveChromeExtensionId = (publicKeyDer: Buffer): string =>
  Array.from(crypto.createHash('sha256').update(publicKeyDer).digest().subarray(0, 16))
    .map(byte => extensionIdAlphabet[byte >> 4] + extensionIdAlphabet[byte & 0x0f])
    .join('');

export const getManagedChromeExtensionPaths = (
  userDataPath: string,
  keyOverride = process.env.AGLIT_MANAGED_CHROME_EXTENSION_KEY_PATH?.trim()
): ManagedChromeExtensionPaths => {
  const root = path.join(userDataPath, 'deploy', 'chrome-extension-managed');
  return {
    root,
    key: keyOverride || path.join(root, 'managed-extension.pem'),
    crx: path.join(root, 'aglit-ai-managed.crx'),
    updateManifest: path.join(root, 'update.xml'),
    metadata: path.join(root, 'metadata.json'),
    unpacked: path.join(root, 'unpacked'),
  };
};

/** Read-only path selection, isolated from legacy runtime bundle writers. */
export const getPreparedChromeExtensionPath = (userDataPath: string): string => {
  const paths = getManagedChromeExtensionPaths(userDataPath);
  const managed =
    process.env.AGLIT_MANAGED_DEVICE === '1' ||
    process.env.AGLIT_MANAGED_DEVICE_ID ||
    process.env.AGLIT_MANAGED_CHROME_EXTENSION_ID;
  return managed && fs.existsSync(paths.metadata)
    ? paths.unpacked
    : path.join(userDataPath, 'chrome-extension');
};

/** Prepare the existing managed identity for Chrome's one-time Load unpacked flow. */
export const prepareManagedChromeExtensionUnpacked = (options: {
  sourceDirectory: string;
  userDataPath: string;
}): { success: true; updated: boolean; path: string } => {
  const paths = getManagedChromeExtensionPaths(options.userDataPath);
  const metadata = JSON.parse(
    fs.readFileSync(paths.metadata, 'utf8')
  ) as ManagedChromeExtensionMetadata;
  // Preparation never creates/replaces the managed signing key or metadata.
  const publicKey = crypto
    .createPublicKey(crypto.createPrivateKey(fs.readFileSync(paths.key)))
    .export({ type: 'spki', format: 'der' });
  const extensionId = deriveChromeExtensionId(publicKey);
  const manifest = JSON.parse(
    fs.readFileSync(path.join(options.sourceDirectory, 'manifest.json'), 'utf8')
  );
  if (metadata.extensionId !== extensionId || manifest.version !== metadata.version) {
    throw new Error(
      'Managed unpacked identity/version does not match the existing managed artifacts'
    );
  }
  const hash = crypto.createHash('sha256');
  const visit = (directory: string) => {
    const entries = fs
      .readdirSync(directory, { withFileTypes: true })
      .sort((a, b) => a.name.localeCompare(b.name));
    for (const entry of entries) {
      if (entry.name === '.DS_Store') continue;
      const fullPath = path.join(directory, entry.name);
      hash.update(
        `${entry.isDirectory() ? 'd' : 'f'}:${path.relative(options.sourceDirectory, fullPath)}\0`
      );
      if (entry.isDirectory()) visit(fullPath);
      else if (entry.isFile()) hash.update(fs.readFileSync(fullPath));
      else
        throw new Error('Managed extension source must contain only regular files and directories');
    }
  };
  visit(options.sourceDirectory);
  if (hash.digest('hex') !== metadata.sourceHash) {
    throw new Error('Managed unpacked source does not match the existing managed artifact hash');
  }
  const target = paths.unpacked;
  const profile = 'globalThis.AGLIT_NATIVE_HOST_PROFILE = "prod";\n';
  const expectedManifest = {
    ...manifest,
    key: publicKey.toString('base64'),
  };
  delete expectedManifest.update_url;
  const identityStamp = JSON.stringify({
    extensionId,
    version: metadata.version,
    sourceHash: metadata.sourceHash,
    profile: 'prod',
  });
  const isCurrent = () => {
    try {
      return (
        !fs.lstatSync(target).isSymbolicLink() &&
        fs.readFileSync(path.join(target, '.managed-unpacked-identity'), 'utf8') ===
          identityStamp &&
        fs.readFileSync(path.join(target, 'manifest.json'), 'utf8') ===
          `${JSON.stringify(expectedManifest, null, 2)}\n` &&
        fs.readFileSync(path.join(target, 'native-host-profile.js'), 'utf8') === profile
      );
    } catch {
      return false;
    }
  };
  if (isCurrent()) return { success: true, updated: false, path: target };

  // Chrome's native picker resolves symlinks. Keep a real directory at the stable
  // registered path; a process-owned lock serializes supervisor/API publication.
  const lock = path.join(paths.root, '.unpacked-prepare.lock');
  let descriptor: number;
  try {
    descriptor = fs.openSync(lock, 'wx', 0o600);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error;
    const owner = Number(fs.readFileSync(lock, 'utf8'));
    if (!Number.isInteger(owner) || owner <= 0)
      throw new Error('Managed unpacked preparation lock is invalid');
    try {
      process.kill(owner, 0);
      throw new Error('Managed unpacked preparation is already running');
    } catch (probe) {
      if ((probe as NodeJS.ErrnoException).code !== 'ESRCH') throw probe;
    }
    fs.unlinkSync(lock);
    descriptor = fs.openSync(lock, 'wx', 0o600);
  }
  fs.writeFileSync(descriptor, String(process.pid));
  const stage = path.join(paths.root, '.unpacked-stage');
  try {
    if (isCurrent()) return { success: true, updated: false, path: target };
    fs.rmSync(stage, { recursive: true, force: true });
    fs.cpSync(options.sourceDirectory, stage, { recursive: true });
    fs.writeFileSync(
      path.join(stage, 'manifest.json'),
      `${JSON.stringify(expectedManifest, null, 2)}\n`
    );
    fs.writeFileSync(path.join(stage, 'native-host-profile.js'), profile);
    fs.writeFileSync(path.join(stage, '.managed-unpacked-identity'), identityStamp);
    if (fs.existsSync(target)) {
      if (process.platform !== 'darwin') {
        throw new Error(
          'Atomic managed unpacked replacement requires the macOS managed artifact path'
        );
      }
      // renameatx_np(RENAME_SWAP) exchanges both entries atomically, including
      // an old directory or symlink. Chrome never sees a missing/partial bundle.
      execFileSync(
        '/usr/bin/python3',
        [
          '-c',
          'import ctypes, os, sys\n' +
            'libc = ctypes.CDLL(None, use_errno=True)\n' +
            'rename = libc.renameatx_np\n' +
            'rename.argtypes = [ctypes.c_int, ctypes.c_char_p, ctypes.c_int, ctypes.c_char_p, ctypes.c_uint]\n' +
            'rename.restype = ctypes.c_int\n' +
            'result = rename(-2, os.fsencode(sys.argv[1]), -2, os.fsencode(sys.argv[2]), 2)\n' +
            'if result != 0: raise OSError(ctypes.get_errno(), "Managed extension atomic directory exchange failed")\n',
          stage,
          target,
        ],
        { timeout: 10000, stdio: ['ignore', 'ignore', 'pipe'] }
      );
    } else {
      fs.renameSync(stage, target);
    }
    return { success: true, updated: true, path: target };
  } finally {
    fs.rmSync(stage, { recursive: true, force: true });
    fs.closeSync(descriptor);
    fs.unlinkSync(lock);
  }
};

const generatePrivateKey = async (): Promise<string> =>
  new Promise((resolve, reject) => {
    crypto.generateKeyPair(
      'rsa',
      {
        modulusLength: 2048,
        publicKeyEncoding: { type: 'spki', format: 'pem' },
        privateKeyEncoding: { type: 'pkcs8', format: 'pem' },
      },
      (error, _publicKey, privateKey) => {
        if (error) reject(error);
        else resolve(privateKey);
      }
    );
  });

const ensurePrivateKey = async (keyPath: string): Promise<string> => {
  try {
    return await fs.promises.readFile(keyPath, 'utf8');
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
  }
  await fs.promises.mkdir(path.dirname(keyPath), { recursive: true, mode: 0o700 });
  const privateKey = await generatePrivateKey();
  try {
    await fs.promises.writeFile(keyPath, privateKey, { mode: 0o600, flag: 'wx' });
    return privateKey;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error;
    return fs.promises.readFile(keyPath, 'utf8');
  }
};

const hashDirectory = async (root: string): Promise<string> => {
  const hash = crypto.createHash('sha256');
  const visit = async (directory: string): Promise<void> => {
    const entries = await fs.promises.readdir(directory, { withFileTypes: true });
    entries.sort((left, right) => left.name.localeCompare(right.name));
    for (const entry of entries) {
      if (entry.name === '.DS_Store') continue;
      const fullPath = path.join(directory, entry.name);
      const relativePath = path.relative(root, fullPath);
      hash.update(entry.isDirectory() ? `d:${relativePath}\0` : `f:${relativePath}\0`);
      if (entry.isDirectory()) {
        await visit(fullPath);
      } else if (entry.isFile()) {
        hash.update(await fs.promises.readFile(fullPath));
      }
    }
  };
  await visit(root);
  return hash.digest('hex');
};

const readMetadata = async (
  metadataPath: string
): Promise<ManagedChromeExtensionMetadata | null> => {
  try {
    return JSON.parse(
      await fs.promises.readFile(metadataPath, 'utf8')
    ) as ManagedChromeExtensionMetadata;
  } catch {
    return null;
  }
};

export const ensureManagedChromeExtensionArtifacts = async (options: {
  sourceDirectory: string;
  userDataPath: string;
}): Promise<ManagedChromeExtensionMetadata> => {
  const paths = getManagedChromeExtensionPaths(options.userDataPath);
  const sourceManifestPath = path.join(options.sourceDirectory, 'manifest.json');
  const sourceManifest = JSON.parse(
    await fs.promises.readFile(sourceManifestPath, 'utf8')
  ) as Record<string, unknown>;
  const version = typeof sourceManifest.version === 'string' ? sourceManifest.version : '';
  if (
    !/^(?:0|[1-9]\d*)(?:\.(?:0|[1-9]\d*)){0,3}$/.test(version) ||
    version.split('.').some(part => Number(part) > 65535) ||
    version.split('.').every(part => Number(part) === 0)
  ) {
    throw new Error(
      `Managed Chrome extension has an invalid manifest version: ${version || '<missing>'}`
    );
  }

  const sourceHash = await hashDirectory(options.sourceDirectory);
  const privateKeyPem = await ensurePrivateKey(paths.key);
  const privateKey = crypto.createPrivateKey(privateKeyPem);
  const publicKeyDer = crypto.createPublicKey(privateKey).export({ type: 'spki', format: 'der' });
  const extensionId = deriveChromeExtensionId(publicKeyDer);
  const existing = await readMetadata(paths.metadata);
  if (
    existing?.extensionId === extensionId &&
    existing.version === version &&
    existing.sourceHash === sourceHash
  ) {
    prepareManagedChromeExtensionUnpacked(options);
    return existing;
  }
  if (existing?.version === version && existing.sourceHash !== sourceHash) {
    throw new Error(
      `Managed Chrome extension content changed without a version bump (still ${version})`
    );
  }

  await fs.promises.mkdir(paths.root, { recursive: true, mode: 0o700 });
  const metadata: ManagedChromeExtensionMetadata = {
    extensionId,
    version,
    sourceHash,
    generatedAt: new Date().toISOString(),
  };
  const temporaryMetadata = `${paths.metadata}.${process.pid}.tmp`;
  await fs.promises.writeFile(temporaryMetadata, `${JSON.stringify(metadata, null, 2)}\n`);
  await fs.promises.rename(temporaryMetadata, paths.metadata);
  try {
    prepareManagedChromeExtensionUnpacked(options);
  } catch (error) {
    // Keep metadata consistent with the previously published bundle on failure.
    if (existing)
      await fs.promises.writeFile(paths.metadata, `${JSON.stringify(existing, null, 2)}\n`);
    else await fs.promises.rm(paths.metadata, { force: true });
    throw error;
  }
  return metadata;
};

/** Retire only this app's loopback force-install rule; preserve all other policy. */
export const retireManagedChromeExtensionMacPolicy = async (options: {
  extensionId: string;
  policyPath?: string;
}): Promise<void> => {
  if (process.platform !== 'darwin') return;
  const policyPaths = options.policyPath
    ? [options.policyPath]
    : [getManagedChromeExtensionMacPolicyPath(), '/Library/Preferences/com.google.Chrome.plist'];
  const script = `
import plistlib, os, sys, tempfile
from urllib.parse import urlparse
policy_path, extension_id = sys.argv[1:]
with open(policy_path, 'rb') as handle: payload = plistlib.load(handle)
settings = payload.get('ExtensionSettings', {})
record = settings.get(extension_id, {})
url = urlparse(record.get('update_url', ''))
if url.hostname != '127.0.0.1' or url.path != '/chrome-extension/update.xml': sys.exit(0)
for key in ('installation_mode', 'update_url', 'override_update_url'): record.pop(key, None)
if not record: settings.pop(extension_id, None)
stat = os.stat(policy_path)
fd, temporary = tempfile.mkstemp(dir=os.path.dirname(policy_path))
try:
    with os.fdopen(fd, 'wb') as handle: plistlib.dump(payload, handle, sort_keys=True)
    os.chmod(temporary, stat.st_mode)
    os.chown(temporary, stat.st_uid, stat.st_gid)
    os.replace(temporary, policy_path)
finally:
    if os.path.exists(temporary): os.unlink(temporary)
`;
  for (const policyPath of policyPaths) {
    if (!fs.existsSync(policyPath)) continue;
    await new Promise<void>((resolve, reject) => {
      const child = spawn(
        '/usr/bin/sudo',
        ['-n', '/usr/bin/python3', '-c', script, policyPath, options.extensionId],
        { stdio: 'ignore', windowsHide: true }
      );
      child.once('error', reject);
      child.once('exit', code =>
        code === 0
          ? resolve()
          : reject(new Error(`Could not retire legacy Aglit Chrome policy (exit ${code})`))
      );
    });
  }
};

export const addManagedExtensionOriginToNativeHosts = async (
  extensionId: string
): Promise<void> => {
  if (process.platform !== 'darwin') return;
  const roots = [
    path.join(os.homedir(), 'Library', 'Application Support', 'Google', 'Chrome'),
    path.join(os.homedir(), 'Library', 'Application Support', 'Chromium'),
  ];
  const origin = `chrome-extension://${extensionId}/`;
  for (const root of roots) {
    const manifestDirectory = path.join(root, 'NativeMessagingHosts');
    const entries = await fs.promises.readdir(manifestDirectory).catch(() => [] as string[]);
    for (const entry of entries) {
      if (!entry.startsWith('com.aglit.') || !entry.endsWith('.json')) continue;
      const manifestPath = path.join(manifestDirectory, entry);
      try {
        const manifest = JSON.parse(await fs.promises.readFile(manifestPath, 'utf8')) as {
          allowed_origins?: unknown;
        };
        const allowedOrigins = Array.isArray(manifest.allowed_origins)
          ? manifest.allowed_origins.filter((value): value is string => typeof value === 'string')
          : [];
        if (!allowedOrigins.includes(origin)) {
          manifest.allowed_origins = [...allowedOrigins, origin];
          await fs.promises.writeFile(manifestPath, `${JSON.stringify(manifest, null, 2)}\n`);
        }
      } catch (error) {
        console.warn(
          `[ManagedChromeExtension] Could not update native host ${manifestPath}:`,
          error
        );
      }
    }
  }
};
