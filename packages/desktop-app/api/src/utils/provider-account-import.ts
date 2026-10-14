import * as fs from 'node:fs';
import * as path from 'node:path';
import { randomUUID } from 'node:crypto';
import type { DiscoveredProvider, ProviderHome } from './provider-home-discovery';

const accountFile: Partial<Record<DiscoveredProvider, string>> = {
  claude: '.credentials.json',
  gemini: 'oauth_creds.json',
  grok: 'auth.json',
};

/** Reject linked custody directories, including linked ancestors, before any write. */
function privateCustodyDirectory(destination: string): boolean {
  const absolute = path.resolve(destination);
  let current = absolute;
  while (true) {
    const stat = fs.lstatSync(current);
    if (!stat.isDirectory() || stat.isSymbolicLink()) return false;
    if (current === absolute && ((stat.mode & 0o077) !== 0 ||
        (typeof process.getuid === 'function' && stat.uid !== process.getuid()))) return false;
    const parent = path.dirname(current);
    if (parent === current) return true;
    current = parent;
  }
}

/** Seed only a selected provider's fixed account file into private app custody.
 * Never copy histories, settings, SDK files, or Codex auth (its proxy guard is separate).
 * Existing app accounts win; source files are never modified.
 */
export function importProviderAccount(provider: DiscoveredProvider, source: ProviderHome, destination: string): boolean {
  // Signed customer startup sets this restriction before API composition. Explicit
  // consented native enrollment uses its own fixed-path driver, never this seeder.
  if (['1', 'true'].includes(process.env.AGLIT_CUSTOMER_VM_ONLY_HOST ?? '')) return false;
  const filename = accountFile[provider];
  if (!filename || source.source === 'runtime' || path.resolve(source.configDir) === path.resolve(destination)) return false;
  let input: number | undefined;
  let output: number | undefined;
  let staged: string | undefined;
  let bytes: Buffer | undefined;
  const target = path.join(destination, filename);
  try {
    if (!privateCustodyDirectory(destination)) return false;
    try {
      fs.lstatSync(target);
      return false;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') return false;
    }
    const sourceFile = path.join(source.configDir, filename);
    const before = fs.lstatSync(sourceFile);
    if (!before.isFile() || before.isSymbolicLink()) return false;
    input = fs.openSync(sourceFile, fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW);
    const stat = fs.fstatSync(input);
    if (!stat.isFile() || stat.size <= 0 || stat.size > 1024 * 1024 ||
        stat.ino !== before.ino || stat.dev !== before.dev ||
        (typeof process.getuid === 'function' && stat.uid !== process.getuid())) return false;
    bytes = fs.readFileSync(input);
    const value: unknown = JSON.parse(bytes.toString('utf8'));
    const after = fs.fstatSync(input);
    if (!value || typeof value !== 'object' || Array.isArray(value) || Object.keys(value).length === 0 ||
        stat.size !== after.size || stat.mtimeMs !== after.mtimeMs || stat.ctimeMs !== after.ctimeMs) return false;
    staged = path.join(destination, '.provider-account-' + randomUUID());
    output = fs.openSync(staged, 'wx', 0o600);
    fs.writeFileSync(output, bytes);
    fs.closeSync(output);
    output = undefined;
    // Atomic publication without replacing a concurrently logged-in/refreshed account.
    fs.linkSync(staged, target);
    return true;
  } catch {
    // Missing, unreadable, invalid or already-owned credentials require normal login.
    return false;
  } finally {
    bytes?.fill(0);
    if (input !== undefined) fs.closeSync(input);
    if (output !== undefined) fs.closeSync(output);
    if (staged !== undefined) {
      try { fs.unlinkSync(staged); } catch { /* exact owned staging file only */ }
    }
  }
}
