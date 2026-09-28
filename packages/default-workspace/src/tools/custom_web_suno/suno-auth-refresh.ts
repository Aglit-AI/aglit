import * as childProcess from 'node:child_process';
import * as crypto from 'node:crypto';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';

const SUNO_COOKIE_NAMES = [
  '__client',
  '__client_Jnxw-muT',
  '__session',
  '__session_Jnxw-muT',
  '__client_uat',
  '__client_uat_Jnxw-muT',
] as const;

const SUNO_COOKIE_HOSTS = ['auth.suno.com', 'suno.com', '.suno.com'] as const;
const MAX_CLOUDFLARE_SECRET_BYTES = 5100;

export type SunoAuthRefreshResult = {
  ok: true;
  cookieParts: number;
  byteLength: number;
  localClientStatus: number;
  localTokenStatus: number;
  uploadedSecrets: string[];
};

const execFile = (
  file: string,
  args: string[],
  options?: childProcess.ExecFileOptions
): Promise<{ stdout: string; stderr: string }> =>
  new Promise((resolve, reject) => {
    childProcess.execFile(file, args, options, (error, stdout, stderr) => {
      if (error) {
        reject(Object.assign(error, { stdout, stderr }));
        return;
      }
      resolve({ stdout: String(stdout || ''), stderr: String(stderr || '') });
    });
  });

const spawnWithInput = (
  command: string,
  args: string[],
  input: string,
  options?: childProcess.SpawnOptions
): Promise<{ stdout: string; stderr: string }> =>
  new Promise((resolve, reject) => {
    const child = childProcess.spawn(command, args, {
      ...options,
      stdio: ['pipe', 'pipe', 'pipe'],
    });
    let stdout = '';
    let stderr = '';
    child.stdout.on('data', data => {
      stdout += String(data);
    });
    child.stderr.on('data', data => {
      stderr += String(data);
    });
    child.on('error', reject);
    child.on('close', code => {
      if (code === 0) {
        resolve({ stdout, stderr });
        return;
      }
      reject(new Error(stderr || stdout || `${command} exited with code ${code}`));
    });
    child.stdin.end(input);
  });

const chromeRoot = (): string =>
  path.join(os.homedir(), 'Library', 'Application Support', 'Google', 'Chrome');

const selectedChromeProfile = (): string => {
  const localStatePath = path.join(chromeRoot(), 'Local State');
  try {
    const parsed = JSON.parse(fs.readFileSync(localStatePath, 'utf8')) as {
      profile?: { last_used?: unknown };
    };
    const lastUsed = typeof parsed.profile?.last_used === 'string' ? parsed.profile.last_used : '';
    if (lastUsed) return lastUsed;
  } catch {
    // Fall through to the current Codex/Aglit profile convention.
  }
  return 'Profile 11';
};

const chromeCookiesPath = (): string => {
  const explicit = process.env.SUNO_CHROME_COOKIES_PATH?.trim();
  if (explicit) return explicit;
  const selected = process.env.SUNO_CHROME_PROFILE?.trim() || selectedChromeProfile();
  return path.join(chromeRoot(), selected, 'Cookies');
};

const chromeSafeStoragePassword = (): string => {
  if (process.platform !== 'darwin') {
    throw new Error('Automatic Suno cookie refresh currently requires macOS Chrome Safe Storage.');
  }
  return childProcess
    .execFileSync('security', ['find-generic-password', '-l', 'Chrome Safe Storage', '-w'], {
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'pipe'],
    })
    .trim();
};

const decryptChromeCookieValue = (params: {
  host: string;
  encryptedHex: string;
  value: string;
  key: Buffer;
}): string => {
  if (params.value) return params.value;
  const encrypted = Buffer.from(params.encryptedHex, 'hex');
  const prefix = encrypted.subarray(0, 3).toString('utf8');
  const data = prefix === 'v10' || prefix === 'v11' ? encrypted.subarray(3) : encrypted;
  const decipher = crypto.createDecipheriv('aes-128-cbc', params.key, Buffer.alloc(16, ' '));
  const plain = Buffer.concat([decipher.update(data), decipher.final()]);
  const hostHash = crypto.createHash('sha256').update(params.host).digest();
  return plain.subarray(0, 32).equals(hostHash)
    ? plain.subarray(32).toString('utf8')
    : plain.toString('utf8');
};

const buildMinimizedSunoCookie = async (): Promise<string> => {
  const sourceCookiesPath = chromeCookiesPath();
  if (!fs.existsSync(sourceCookiesPath)) {
    throw new Error(`Chrome Cookies database not found at ${sourceCookiesPath}`);
  }

  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'suno-cookie-refresh-'));
  const copiedDbPath = path.join(tmpDir, 'Cookies');
  try {
    fs.copyFileSync(sourceCookiesPath, copiedDbPath);
    const password = chromeSafeStoragePassword();
    const key = crypto.pbkdf2Sync(password, 'saltysalt', 1003, 16, 'sha1');
    const query = `select host_key,name,hex(encrypted_value),value from cookies where host_key in (${SUNO_COOKIE_HOSTS.map(
      host => `'${host}'`
    ).join(',')}) and name in (${SUNO_COOKIE_NAMES.map(name => `'${name}'`).join(
      ','
    )}) order by case host_key when 'auth.suno.com' then 1 when 'suno.com' then 2 when '.suno.com' then 3 else 9 end,name`;
    const { stdout } = await execFile('sqlite3', ['-separator', '\t', copiedDbPath, query]);
    const byName = new Map<string, string>();
    for (const row of stdout.trim().split('\n').filter(Boolean)) {
      const [host, name, encryptedHex, value = ''] = row.split('\t');
      if (!host || !name || byName.has(name)) continue;
      try {
        const decrypted = decryptChromeCookieValue({ host, encryptedHex, value, key });
        if (decrypted && /^[\x20-\x7e]+$/.test(decrypted)) {
          byName.set(name, decrypted);
        }
      } catch {
        // Ignore stale or undecryptable cookie rows; another scoped row may be usable.
      }
    }

    for (const required of ['__client', '__session', '__client_uat']) {
      if (!byName.has(required)) throw new Error(`Missing required Suno cookie ${required}.`);
    }

    const cookie = SUNO_COOKIE_NAMES.filter(name => byName.has(name))
      .map(name => `${name}=${byName.get(name)}`)
      .join('; ');
    const byteLength = Buffer.byteLength(cookie, 'utf8');
    if (byteLength > MAX_CLOUDFLARE_SECRET_BYTES) {
      throw new Error(`Minimized SUNO_COOKIE is too large for Cloudflare secret (${byteLength} bytes).`);
    }
    return cookie;
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
};

const parseCookieValue = (cookie: string, name: string): string | undefined => {
  for (const part of cookie.split(';')) {
    const [rawKey, ...rawValue] = part.trim().split('=');
    if (rawKey === name) return rawValue.join('=').trim() || undefined;
  }
  return undefined;
};

const verifySunoCookie = async (
  cookie: string
): Promise<{ localClientStatus: number; localTokenStatus: number }> => {
  const clientToken = parseCookieValue(cookie, '__client');
  if (!clientToken) throw new Error('SUNO_COOKIE is missing __client.');
  const headers = { accept: 'application/json', cookie, authorization: clientToken };
  const clientResponse = await fetch(
    'https://auth.suno.com/v1/client?__clerk_api_version=2025-11-10&_clerk_js_version=5.117.0',
    { headers }
  );
  const clientPayload = (await clientResponse.json().catch(() => null)) as {
    response?: { last_active_session_id?: string; lastActiveSessionId?: string };
  } | null;
  const sessionId =
    clientPayload?.response?.last_active_session_id || clientPayload?.response?.lastActiveSessionId;
  if (!clientResponse.ok || !sessionId) {
    throw new Error(`Suno Clerk client check failed (${clientResponse.status}).`);
  }
  const tokenResponse = await fetch(
    `https://auth.suno.com/v1/client/sessions/${encodeURIComponent(
      sessionId
    )}/tokens?__clerk_api_version=2025-11-10&_clerk_js_version=5.117.0`,
    { method: 'POST', headers }
  );
  const tokenPayload = (await tokenResponse.json().catch(() => null)) as { jwt?: string } | null;
  if (!tokenResponse.ok || !tokenPayload?.jwt) {
    throw new Error(`Suno token mint check failed (${tokenResponse.status}).`);
  }
  return { localClientStatus: clientResponse.status, localTokenStatus: tokenResponse.status };
};

const findRepoRoot = (): string => {
  let current = process.cwd();
  for (let index = 0; index < 8; index += 1) {
    if (fs.existsSync(path.join(current, 'pnpm-workspace.yaml'))) return current;
    const parent = path.dirname(current);
    if (parent === current) break;
    current = parent;
  }
  return path.resolve(__dirname, '../../../../..');
};

const uploadCloudflareSecret = async (name: string, value: string): Promise<void> => {
  await spawnWithInput(
    'pnpm',
    [
      '--filter',
      '@aglit-ai/public-api',
      'exec',
      'wrangler',
      'secret',
      'put',
      name,
      '--config',
      'wrangler-third-party-api.toml',
    ],
    value,
    { cwd: findRepoRoot() }
  );
};

export const refreshSunoCloudflareAuth = async (): Promise<SunoAuthRefreshResult> => {
  if (process.env.SUNO_AUTO_REFRESH_DISABLED === '1') {
    throw new Error('Automatic Suno auth refresh is disabled by SUNO_AUTO_REFRESH_DISABLED=1.');
  }
  const cookie = await buildMinimizedSunoCookie();
  const verification = await verifySunoCookie(cookie);
  await uploadCloudflareSecret('SUNO_COOKIE', cookie);
  return {
    ok: true,
    cookieParts: cookie.split('; ').filter(Boolean).length,
    byteLength: Buffer.byteLength(cookie, 'utf8'),
    uploadedSecrets: ['SUNO_COOKIE'],
    ...verification,
  };
};
