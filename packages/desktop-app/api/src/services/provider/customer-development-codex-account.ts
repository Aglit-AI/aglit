import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { readCustomerGuestLocalOwner } from '../user/customer-guest-local-owner';
import { parseCustomerMacModelSelection } from '../../../../electron/customer-mac-model-selection-contract';

/** Explicit source-development account routing, never a failed-proxy fallback. */
export function usesCustomerDevelopmentCodexAccount(): boolean {
  if (process.env.NODE_ENV !== 'development' || process.env.AGLIT_LOCAL_GUEST !== '1' ||
      process.env.AGLIT_MANAGED_DEVICE === '1' || process.env.AGLIT_MANAGED_RUNTIME === '1' ||
      process.env.AGLIT_MANAGED_DEVICE_ID) return false;
  const owner = readCustomerGuestLocalOwner();
  if (owner?.kind !== 'customer-local-guest-owner-v1') return false;
  const profile = path.join(os.userInfo().homedir, 'Library/Application Support/Aglit Customer Guest/profile');
  const file = path.join(profile, 'mac-model-selection.json');
  const fd = fs.openSync(file, fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW);
  try {
    const stat = fs.fstatSync(fd), named = fs.lstatSync(file);
    if (!stat.isFile() || stat.uid !== owner.guestUid || stat.nlink !== 1 ||
        (stat.mode & 0o777) !== 0o600 || stat.size < 1 || stat.size > 4096 ||
        fs.realpathSync(file) !== file || stat.dev !== named.dev || stat.ino !== named.ino)
      throw Error('Original development model selection required');
    const selection = parseCustomerMacModelSelection(JSON.parse(fs.readFileSync(fd, 'utf8')), owner);
    const after = fs.fstatSync(fd);
    if (after.size !== stat.size || after.mtimeMs !== stat.mtimeMs || after.ctimeMs !== stat.ctimeMs)
      throw Error('Original development model selection changed');
    // The physically signed customer source container exercises the native
    // broker and its held worker admission. This only disables direct account
    // seeding; the flag itself grants no broker/session authorization.
    return selection.provider === 'codex' && process.env.AGLIT_DEV_SIGNED_CUSTOMER_CONTAINER !== '1';
  } finally { fs.closeSync(fd); }
}

export function removeDevelopmentCodexProxyEnvironment(env: Record<string, string | undefined>): void {
  for (const key of ['OPENAI_BASE_URL', 'OPENAI_API_KEY', 'AGLIT_LOCAL_MODEL_PROXY_BASE_URL',
    'AGLIT_PUBLIC_MODEL_PROXY_BASE_URL', 'AGLIT_PUBLIC_API_ACCESS_TOKEN', 'AGLIT_PROXY_DUMMY_TOKEN',
    'AGLIT_PREFER_LOCAL_MODEL_PROXY', 'AGLIT_FORCE_CODEX_AGLIT_MODEL_PROVIDER']) delete env[key];
}

/** Seed only the original Host-approved ChatGPT account; preserve refreshed session auth. */
export function prepareCustomerDevelopmentCodexAccount(destination: string): void {
  if (!usesCustomerDevelopmentCodexAccount()) throw Error('Original development guest required');
  const owner = readCustomerGuestLocalOwner()!;
  const home = os.userInfo().homedir;
  const profile = path.join(home, 'Library/Application Support/Aglit Customer Guest/profile');
  const read = (file: string, maximum: number) => {
    const fd = fs.openSync(file, fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW);
    try {
      const st = fs.fstatSync(fd);
      if (!st.isFile() || st.uid !== process.getuid?.() || st.nlink !== 1 ||
          (st.mode & 0o777) !== 0o600 || st.size < 1 || st.size > maximum) throw Error('Private original account required');
      const bytes = fs.readFileSync(fd), after = fs.fstatSync(fd), named = fs.lstatSync(file);
      if (after.size !== st.size || after.mtimeMs !== st.mtimeMs || after.ctimeMs !== st.ctimeMs ||
          named.dev !== st.dev || named.ino !== st.ino) { bytes.fill(0); throw Error('Original account changed'); }
      return bytes;
    } finally { fs.closeSync(fd); }
  };
  const parent = fs.lstatSync(path.dirname(destination));
  if (!parent.isDirectory() || parent.isSymbolicLink() || parent.uid !== process.getuid?.() ||
      (parent.mode & 0o077) || fs.realpathSync(path.dirname(destination)) !== path.dirname(destination))
    throw Error('Private Codex session home required');
  const record = read(path.join(profile, 'provider-account-copies/codex.json'), 4096);
  let ledger;
  try { ledger = JSON.parse(record.toString('utf8')); } finally { record.fill(0); }
  if (ledger.provider !== 'codex' || ledger.state !== 'ready' ||
      ['installationId', 'hostBinding', 'vmId'].some(key => ledger[key] !== owner[key as keyof typeof owner]))
    throw Error('Host-approved development account required');
  const source = read(path.join(home, '.codex/auth.json'), 1048576);
  try {
    if (createHash('sha256').update(source).digest('hex') !== ledger.sha) throw Error('Original Host account changed');
    const original = JSON.parse(source.toString('utf8'));
    const validate = (auth: typeof original) => {
      if (auth.auth_mode !== 'chatgpt' || !auth.tokens?.access_token || !auth.tokens?.refresh_token ||
          !auth.tokens?.id_token || auth.tokens.account_id !== original.tokens.account_id)
        throw Error('Original ChatGPT account required');
    };
    if (typeof original.tokens?.account_id !== 'string' || !original.tokens.account_id)
      throw Error('Original ChatGPT account identity required');
    validate(original);
    if (JSON.stringify(readCustomerGuestLocalOwner()) !== JSON.stringify(owner))
      throw Error('Original development guest changed');
    try {
      const existing = read(destination, 1048576);
      try { validate(JSON.parse(existing.toString('utf8'))); } finally { existing.fill(0); }
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
      fs.writeFileSync(destination, source, { flag: 'wx', mode: 0o600 });
    }
  } finally { source.fill(0); }
}
