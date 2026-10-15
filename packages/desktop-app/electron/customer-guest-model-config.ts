import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';

/** Private guest boot configuration. Never return this result to IPC, HTTP or logs. */
export function readCustomerGuestModelEnvironment(profile: string): {
  AGLIT_LOCAL_MODEL_PROXY_BASE_URL: string;
  AGLIT_PROXY_DUMMY_TOKEN: string;
} | null {
  if (process.env.AGLIT_LOCAL_GUEST !== '1')
    throw new Error('Private guest model configuration unavailable');
  const expected = path.join(os.homedir(), 'Library', 'Application Support', 'Aglit Customer Guest', 'profile');
  if (profile !== expected) throw new Error('Private guest model configuration unavailable');
  let handle: number | undefined;
  let bytes: Buffer | undefined;
  try {
    // Validate every guest-owned path component below Application Support, not only the leaf.
    for (const directory of [path.dirname(expected), expected]) {
      const stat = fs.lstatSync(directory);
      if (!stat.isDirectory() || stat.isSymbolicLink() || stat.uid !== process.getuid?.() ||
          (stat.mode & 0o077) !== 0 || fs.realpathSync(directory) !== directory)
        throw new Error('Private guest model configuration unavailable');
    }
    try {
      handle = fs.openSync(path.join(expected, 'customer-model-transport.json'), fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW);
    } catch (error) {
      // Fresh guest can start before the native controller establishes its private tunnel.
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return null;
      throw error;
    }
    const stat = fs.fstatSync(handle);
    if (!stat.isFile() || stat.uid !== process.getuid?.() || stat.nlink !== 1 ||
        (stat.mode & 0o777) !== 0o600 || stat.size < 1 || stat.size > 4096)
      throw new Error('Private guest model configuration unavailable');
    bytes = fs.readFileSync(handle);
    const config = JSON.parse(bytes.toString('utf8'));
    if (!config || typeof config !== 'object' || Array.isArray(config) ||
        !((config.version === 1 && Object.keys(config).sort().join(',') === 'baseUrl,connectionId,token,version') ||
          (config.version === 2 && Object.keys(config).sort().join(',') === 'baseUrl,connectionId,purpose,token,version' &&
            ['inference', 'browser-only'].includes(config.purpose))) || config.baseUrl !== 'http://127.0.0.1:49281' ||
        typeof config.token !== 'string' || !/^[0-9a-f]{64}$/.test(config.token) ||
        typeof config.connectionId !== 'string' ||
        !/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/.test(config.connectionId))
      throw new Error('Private guest model configuration unavailable');
    // Browser authority is independent of the Claude CLI inference process.
    if (config.version === 2 && config.purpose === 'browser-only') return null;
    return { AGLIT_LOCAL_MODEL_PROXY_BASE_URL: config.baseUrl, AGLIT_PROXY_DUMMY_TOKEN: config.token };
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return null;
    throw new Error('Private guest model configuration unavailable');
  }
  finally { bytes?.fill(0); if (handle !== undefined) fs.closeSync(handle); }
}
