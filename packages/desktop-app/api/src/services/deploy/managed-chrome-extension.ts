import * as crypto from 'crypto';
import * as fs from 'fs';
import * as http from 'http';
import * as os from 'os';
import * as path from 'path';
import { execFileSync, spawn } from 'child_process';

export const MANAGED_CHROME_EXTENSION_UPDATE_PORT = 49119;
export const MANAGED_CHROME_EXTENSION_UPDATE_PATH = '/chrome-extension/update.xml';
export const MANAGED_CHROME_EXTENSION_CRX_PATH = '/chrome-extension/aglit-ai-managed.crx';
export const MANAGED_CHROME_EXTENSION_METADATA_PATH = '/chrome-extension/metadata.json';
export const getManagedChromeExtensionMacPolicyPath = (
  username = process.env.USER?.trim() || os.userInfo().username
): string => path.join('/Library/Managed Preferences', username, 'com.google.Chrome.plist');

export type ManagedChromeExtensionMetadata = {
  extensionId: string;
  version: string;
  sourceHash: string;
  updateUrl: string;
  crxUrl: string;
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
    update_url: metadata.updateUrl,
  };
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

const resolveChromeExecutable = async (): Promise<string> => {
  const configured = process.env.AGLIT_MANAGED_CHROME_EXECUTABLE?.trim();
  const candidates = [
    configured,
    process.platform === 'darwin'
      ? '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome'
      : null,
    process.platform === 'darwin'
      ? path.join(os.homedir(), 'Applications/Google Chrome.app/Contents/MacOS/Google Chrome')
      : null,
    process.platform === 'win32'
      ? path.join(
          process.env.PROGRAMFILES || 'C:\\Program Files',
          'Google/Chrome/Application/chrome.exe'
        )
      : null,
    process.platform === 'linux' ? '/usr/bin/google-chrome' : null,
    process.platform === 'linux' ? '/usr/bin/google-chrome-stable' : null,
    process.platform === 'linux' ? '/usr/bin/chromium' : null,
  ].filter((candidate): candidate is string => Boolean(candidate));
  for (const candidate of candidates) {
    try {
      await fs.promises.access(candidate, fs.constants.X_OK);
      return candidate;
    } catch {
      // Try the next platform-specific executable.
    }
  }
  throw new Error('Google Chrome executable was not found for managed extension packaging');
};

const runChromePacker = async (
  chromeExecutable: string,
  extensionDirectory: string,
  keyPath: string,
  profileDirectory: string
): Promise<void> =>
  new Promise((resolve, reject) => {
    const child = spawn(
      chromeExecutable,
      [
        `--user-data-dir=${profileDirectory}`,
        '--no-first-run',
        '--disable-default-apps',
        `--pack-extension=${extensionDirectory}`,
        `--pack-extension-key=${keyPath}`,
      ],
      { stdio: ['ignore', 'ignore', 'pipe'], windowsHide: true }
    );
    let stderr = '';
    child.stderr?.on('data', chunk => {
      if (stderr.length < 16_384) stderr += String(chunk);
    });
    child.once('error', reject);
    child.once('exit', code => {
      if (code === 0) resolve();
      else reject(new Error(`Chrome extension packer exited with ${code}: ${stderr.trim()}`));
    });
  });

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
  updatePort?: number;
}): Promise<ManagedChromeExtensionMetadata> => {
  const updatePort = options.updatePort ?? MANAGED_CHROME_EXTENSION_UPDATE_PORT;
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
  const updateUrl = `http://127.0.0.1:${updatePort}${MANAGED_CHROME_EXTENSION_UPDATE_PATH}`;
  const crxUrl = `http://127.0.0.1:${updatePort}${MANAGED_CHROME_EXTENSION_CRX_PATH}`;
  const existing = await readMetadata(paths.metadata);
  if (
    existing?.extensionId === extensionId &&
    existing.version === version &&
    existing.sourceHash === sourceHash &&
    (await fs.promises.stat(paths.crx).catch(() => null))?.isFile()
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
  const temporaryRoot = await fs.promises.mkdtemp(path.join(paths.root, '.build-'));
  try {
    const stagedExtension = path.join(temporaryRoot, 'extension');
    await fs.promises.cp(options.sourceDirectory, stagedExtension, {
      recursive: true,
      filter: source => path.basename(source) !== '.DS_Store',
    });
    const stagedManifestPath = path.join(stagedExtension, 'manifest.json');
    const stagedManifest = {
      ...sourceManifest,
      key: publicKeyDer.toString('base64'),
      update_url: updateUrl,
    };
    await fs.promises.writeFile(stagedManifestPath, `${JSON.stringify(stagedManifest, null, 2)}\n`);
    const chromeExecutable = await resolveChromeExecutable();
    const packerProfile = path.join(temporaryRoot, 'chrome-profile');
    await runChromePacker(chromeExecutable, stagedExtension, paths.key, packerProfile);
    const packedCrx = `${stagedExtension}.crx`;
    const metadata: ManagedChromeExtensionMetadata = {
      extensionId,
      version,
      sourceHash,
      updateUrl,
      crxUrl,
      generatedAt: new Date().toISOString(),
    };
    const updateManifest =
      '<?xml version="1.0" encoding="UTF-8"?>\n' +
      '<gupdate xmlns="http://www.google.com/update2/response" protocol="2.0">' +
      `<app appid="${extensionId}"><updatecheck codebase="${crxUrl}" version="${version}" /></app>` +
      '</gupdate>\n';
    await fs.promises.writeFile(path.join(temporaryRoot, 'update.xml'), updateManifest);
    await fs.promises.writeFile(
      path.join(temporaryRoot, 'metadata.json'),
      `${JSON.stringify(metadata, null, 2)}\n`
    );
    await fs.promises.rename(packedCrx, paths.crx);
    await fs.promises.rename(path.join(temporaryRoot, 'update.xml'), paths.updateManifest);
    await fs.promises.rename(path.join(temporaryRoot, 'metadata.json'), paths.metadata);
    prepareManagedChromeExtensionUnpacked(options);
    return metadata;
  } finally {
    await fs.promises.rm(temporaryRoot, { recursive: true, force: true });
  }
};

const sendFile = async (
  res: http.ServerResponse,
  filePath: string,
  contentType: string
): Promise<void> => {
  try {
    const stat = await fs.promises.stat(filePath);
    res.writeHead(200, {
      'Cache-Control': 'no-store',
      'Content-Type': contentType,
      'Content-Length': stat.size,
      'X-Content-Type-Options': 'nosniff',
    });
    fs.createReadStream(filePath)
      .once('error', () => res.destroy())
      .pipe(res);
  } catch {
    res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
    res.end('Not found');
  }
};

export const createManagedChromeExtensionUpdateServer = (
  paths: ManagedChromeExtensionPaths
): http.Server =>
  http.createServer((req, res) => {
    const method = (req.method || 'GET').toUpperCase();
    const url = new URL(req.url || '/', 'http://127.0.0.1');
    if (method !== 'GET') {
      res.writeHead(405, { Allow: 'GET' });
      res.end();
      return;
    }
    if (url.pathname === MANAGED_CHROME_EXTENSION_UPDATE_PATH) {
      void sendFile(res, paths.updateManifest, 'application/xml; charset=utf-8');
      return;
    }
    if (url.pathname === MANAGED_CHROME_EXTENSION_CRX_PATH) {
      void sendFile(res, paths.crx, 'application/x-chrome-extension');
      return;
    }
    if (url.pathname === MANAGED_CHROME_EXTENSION_METADATA_PATH) {
      void sendFile(res, paths.metadata, 'application/json; charset=utf-8');
      return;
    }
    res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
    res.end('Not found');
  });

export const installManagedChromeExtensionMacPolicy = async (options: {
  metadata: ManagedChromeExtensionMetadata;
  policyPath?: string;
  runCommand?: (command: string, args: string[]) => Promise<void>;
}): Promise<boolean> => {
  if (process.platform !== 'darwin') return true;
  const policyPath = options.policyPath || getManagedChromeExtensionMacPolicyPath();
  const temporaryPath = path.join(
    os.tmpdir(),
    `com.google.Chrome.aglit-managed-${process.pid}-${crypto.randomUUID()}.plist`
  );
  const run =
    options.runCommand ||
    ((command: string, args: string[]) =>
      new Promise<void>((resolve, reject) => {
        const child = spawn(command, args, { stdio: 'ignore', windowsHide: true });
        child.once('error', reject);
        child.once('exit', code =>
          code === 0 ? resolve() : reject(new Error(`${command} exited with ${code}`))
        );
      }));
  try {
    await writeManagedChromeExtensionPolicyFile({
      existingPolicyPath: policyPath,
      outputPath: temporaryPath,
      metadata: options.metadata,
    });
    let lastError: unknown;
    for (let attempt = 0; attempt < 3; attempt += 1) {
      try {
        await run('/usr/bin/sudo', ['-n', 'mkdir', '-p', path.dirname(policyPath)]);
        // One install operation replaces the complete policy with the intended ownership and
        // permissions; Chrome never observes the intermediate cp/chmod/chown states.
        await run('/usr/bin/sudo', [
          '-n',
          '/usr/bin/install',
          '-o',
          'root',
          '-g',
          'wheel',
          '-m',
          '644',
          temporaryPath,
          policyPath,
        ]);
        return true;
      } catch (error) {
        lastError = error;
        if (attempt < 2) await new Promise(resolve => setTimeout(resolve, 250 * (attempt + 1)));
      }
    }
    throw lastError;
  } catch (error) {
    console.warn(
      `[ManagedChromeExtension] Policy install unavailable; continuing without force-install policy: ${
        error instanceof Error ? error.message : String(error)
      }`
    );
    return false;
  } finally {
    await fs.promises.rm(temporaryPath, { force: true });
  }
};

export const writeManagedChromeExtensionPolicyFile = async (options: {
  existingPolicyPath: string;
  outputPath: string;
  metadata: Pick<ManagedChromeExtensionMetadata, 'extensionId' | 'updateUrl'>;
}): Promise<void> => {
  const python = `
import plistlib, os, sys
policy_path, output_path, extension_id, update_url = sys.argv[1:]
payload = {}
if os.path.exists(policy_path):
    try:
        with open(policy_path, 'rb') as handle:
            loaded = plistlib.load(handle)
        if isinstance(loaded, dict): payload = loaded
    except Exception: pass
settings = payload.get('ExtensionSettings')
if not isinstance(settings, dict): settings = {}
record = settings.get(extension_id)
if not isinstance(record, dict): record = {}
record.update({
    'installation_mode': 'force_installed',
    'update_url': update_url,
    'override_update_url': True,
    'file_url_navigation_allowed': True,
})
settings[extension_id] = record
payload['ExtensionSettings'] = settings
with open(output_path, 'wb') as handle:
    plistlib.dump(payload, handle, fmt=plistlib.FMT_XML, sort_keys=True)
`;
  await new Promise<void>((resolve, reject) => {
    const child = spawn(
      '/usr/bin/python3',
      [
        '-c',
        python,
        options.existingPolicyPath,
        options.outputPath,
        options.metadata.extensionId,
        options.metadata.updateUrl,
      ],
      { stdio: 'ignore', windowsHide: true }
    );
    child.once('error', reject);
    child.once('exit', code =>
      code === 0 ? resolve() : reject(new Error(`/usr/bin/python3 exited with ${code}`))
    );
  });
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
