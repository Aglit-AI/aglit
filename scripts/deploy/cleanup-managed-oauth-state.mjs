#!/usr/bin/env node

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const SENSITIVE_KEY_RE = /(access.?token|refresh.?token|id.?token|secret|password|credential|api.?key|csrf|sessionid|session_id|cookie|authorization)/i;

const usage = () => `Usage:
  cleanup-managed-oauth-state.mjs --user-data <path> --keep-email <email> [--remove-email <email>] [--enforce-only-kept] [--dry-run]

Purpose:
  Remove stale account-scoped OAuth/session material from Aglit managed-device user data.
  This is intended for managed VM account rotation, for example making a Miki device use
  only miki@aglit.ai and deleting demoaglit OAuth state.

Options:
  --user-data <path>          Aglit userData directory. Defaults to the current platform prod path.
  --keep-email <email[,..]>   Account email(s) allowed to remain.
  --remove-email <email[,..]> Account email(s) to remove. Repeatable.
  --enforce-only-kept         Remove any account-scoped entry whose email is not in --keep-email.
  --managed-accounts-only     Clean only provisioned account/password files; preserve OAuth, CLI, and browser sessions.
  --device-id <id>            With --managed-accounts-only, clean only this device's account file.
  --include-home-cli-stores   Also clean ~/.vercel, ~/.config/gh, ~/.gemini, ~/.claude, ~/.codex.
  --include-browser-profiles  Also clean local Chrome/Chromium profile account metadata, autofill, and saved-login rows for removed emails.
  --include-browser-provider-cookies
                            Also clear browser cookies for GitHub/Vercel and removed-account provider hostnames.
  --dry-run                   Report planned changes without writing.
  --json                      Print machine-readable JSON only.
  --help                      Show this help.`;

const args = process.argv.slice(2);

const readValues = name => {
  const values = [];
  for (let i = 0; i < args.length; i += 1) {
    if (args[i] === name && args[i + 1]) {
      values.push(...args[i + 1].split(','));
      i += 1;
    }
  }
  return values
    .map(value => value.trim().toLowerCase())
    .filter(Boolean);
};

const readOption = name => {
  const index = args.indexOf(name);
  return index >= 0 ? args[index + 1] ?? '' : '';
};

const hasFlag = name => args.includes(name);

if (hasFlag('--help')) {
  console.log(usage());
  process.exit(0);
}

const keepEmails = new Set(readValues('--keep-email'));
const removeEmails = new Set(readValues('--remove-email'));
const enforceOnlyKept = hasFlag('--enforce-only-kept');
const managedAccountsOnly = hasFlag('--managed-accounts-only');
const scopedDeviceId = readOption('--device-id').trim();
const dryRun = hasFlag('--dry-run');
const jsonOnly = hasFlag('--json');
if (scopedDeviceId && !managedAccountsOnly) {
  throw new Error('--device-id requires --managed-accounts-only.');
}
const includeHomeCliStores = hasFlag('--include-home-cli-stores');
const includeBrowserProfiles = hasFlag('--include-browser-profiles');
const includeBrowserProviderCookies = hasFlag('--include-browser-provider-cookies');

for (const email of [...keepEmails, ...removeEmails]) {
  if (!EMAIL_RE.test(email)) {
    throw new Error(`Invalid email: ${email}`);
  }
}

if (keepEmails.size === 0 && removeEmails.size === 0) {
  throw new Error('Provide --keep-email, --remove-email, or both.');
}

if (enforceOnlyKept && keepEmails.size === 0) {
  throw new Error('--enforce-only-kept requires --keep-email.');
}

const defaultUserData = () => {
  if (process.env.AGLIT_USER_DATA_PATH?.trim()) {
    return process.env.AGLIT_USER_DATA_PATH.trim();
  }
  if (process.platform === 'darwin') {
    return path.join(os.homedir(), 'Library', 'Application Support', 'Aglit AI');
  }
  if (process.platform === 'win32') {
    return path.join(process.env.APPDATA || path.join(os.homedir(), 'AppData', 'Roaming'), 'Aglit AI');
  }
  return path.join(os.homedir(), '.config', 'Aglit AI');
};

const userData = path.resolve(readOption('--user-data') || defaultUserData());
const timestamp = new Date().toISOString().replace(/[:.]/g, '-');
const backupRoot = path.join(userData, 'security', `oauth-cleanup-backups-${timestamp}`);
const report = {
  userData,
  dryRun,
  keepEmails: [...keepEmails],
  removeEmails: [...removeEmails],
  enforceOnlyKept,
  managedAccountsOnly,
  deviceId: scopedDeviceId || null,
  includeHomeCliStores,
  includeBrowserProfiles,
  includeBrowserProviderCookies,
  backups: [],
  changedFiles: [],
  removedFiles: [],
  skippedFiles: [],
  findings: [],
};

const normalizeEmail = value => (typeof value === 'string' ? value.trim().toLowerCase() : '');

const shouldRemoveEmail = email => {
  const normalized = normalizeEmail(email);
  if (!normalized) {
    return false;
  }
  if (keepEmails.has(normalized)) {
    return false;
  }
  if (removeEmails.has(normalized)) {
    return true;
  }
  return enforceOnlyKept;
};

const containsEmail = (value, predicate) => {
  if (typeof value === 'string') {
    const normalized = normalizeEmail(value);
    return EMAIL_RE.test(normalized) && predicate(normalized);
  }
  if (Array.isArray(value)) {
    return value.some(item => containsEmail(item, predicate));
  }
  if (value && typeof value === 'object') {
    return Object.entries(value).some(([key, item]) => containsEmail(key, predicate) || containsEmail(item, predicate));
  }
  return false;
};

const collectEmails = (value, emails = new Set()) => {
  if (typeof value === 'string') {
    const normalized = normalizeEmail(value);
    if (EMAIL_RE.test(normalized)) {
      emails.add(normalized);
    }
  } else if (Array.isArray(value)) {
    for (const item of value) {
      collectEmails(item, emails);
    }
  } else if (value && typeof value === 'object') {
    for (const [key, item] of Object.entries(value)) {
      collectEmails(key, emails);
      collectEmails(item, emails);
    }
  }
  return emails;
};

const scrub = value => {
  if (Array.isArray(value)) {
    return value.map(scrub);
  }
  if (value && typeof value === 'object') {
    return Object.fromEntries(
      Object.entries(value).map(([key, item]) => [key, SENSITIVE_KEY_RE.test(key) ? '[REDACTED]' : scrub(item)])
    );
  }
  if (typeof value === 'string' && value.length > 120) {
    return `${value.slice(0, 32)}...`;
  }
  return value;
};

const backupFile = filePath => {
  if (dryRun) {
    return null;
  }
  let relative = path.relative(userData, filePath);
  if (relative.startsWith('..') || path.isAbsolute(relative)) {
    const homeRelative = path.relative(os.homedir(), filePath);
    relative =
      !homeRelative.startsWith('..') && !path.isAbsolute(homeRelative)
        ? path.join('external-home', homeRelative)
        : path.join('external-absolute', path.resolve(filePath).replace(/^[/\\]+/, ''));
  }
  relative = relative.replace(/[:]/g, '_');
  const target = path.join(backupRoot, relative);
  fs.mkdirSync(path.dirname(target), { recursive: true, mode: 0o700 });
  fs.copyFileSync(filePath, target);
  try {
    fs.chmodSync(target, 0o600);
  } catch {
    // Best effort on non-POSIX filesystems.
  }
  report.backups.push({ file: filePath, backup: target });
  return target;
};

const readJson = filePath => JSON.parse(fs.readFileSync(filePath, 'utf8'));

const writeJson = (filePath, value) => {
  if (dryRun) {
    return;
  }
  const tmp = `${filePath}.${Date.now()}-${Math.random().toString(36).slice(2)}.tmp`;
  fs.writeFileSync(tmp, `${JSON.stringify(value, null, 2)}\n`, { mode: 0o600 });
  fs.renameSync(tmp, filePath);
  try {
    fs.chmodSync(filePath, 0o600);
  } catch {
    // Best effort on non-POSIX filesystems.
  }
};

const removeFile = (filePath, reason) => {
  if (!fs.existsSync(filePath)) {
    return;
  }
  backupFile(filePath);
  if (!dryRun) {
    fs.rmSync(filePath, { force: true });
  }
  report.removedFiles.push({ file: filePath, reason });
};

const changeFile = (filePath, before, after, reason, details = {}) => {
  backupFile(filePath);
  writeJson(filePath, after);
  report.changedFiles.push({ file: filePath, reason, details: scrub(details) });
};

const cleanUnifiedOauthStore = filePath => {
  if (!fs.existsSync(filePath)) {
    report.skippedFiles.push({ file: filePath, reason: 'missing' });
    return;
  }
  const data = readJson(filePath);
  const storage = data?.sessions && typeof data.sessions === 'object' ? data.sessions : data;
  if (!storage || typeof storage !== 'object' || !storage.userSessions) {
    report.skippedFiles.push({ file: filePath, reason: 'not_unified_oauth_store' });
    return;
  }

  const before = JSON.stringify(data);
  const userSessions = storage.userSessions && typeof storage.userSessions === 'object' ? storage.userSessions : {};
  const activeSessionIndex =
    storage.activeSessionIndex && typeof storage.activeSessionIndex === 'object'
      ? storage.activeSessionIndex
      : {};
  const removedSessions = [];

  for (const [sessionId, session] of Object.entries({ ...userSessions })) {
    const email = normalizeEmail(session?.user?.email);
    if (shouldRemoveEmail(email)) {
      removedSessions.push({ sessionId, email });
      delete userSessions[sessionId];
    }
  }

  for (const [email, sessionId] of Object.entries({ ...activeSessionIndex })) {
    if (shouldRemoveEmail(email) || !userSessions[sessionId]) {
      delete activeSessionIndex[email];
    }
  }

  if (enforceOnlyKept && keepEmails.size === 1) {
    const [keepEmail] = [...keepEmails];
    const remainingForKeep = Object.entries(userSessions).filter(
      ([, session]) => normalizeEmail(session?.user?.email) === keepEmail
    );
    for (const [sessionId, session] of Object.entries(userSessions)) {
      const email = normalizeEmail(session?.user?.email);
      const shouldBeActive = email === keepEmail && sessionId === remainingForKeep.at(-1)?.[0];
      if (session?.session && typeof session.session === 'object') {
        session.session.isActive = shouldBeActive;
        if (shouldBeActive) {
          session.session.lastActivity = new Date().toISOString();
        }
      }
    }
    for (const key of Object.keys(activeSessionIndex)) {
      delete activeSessionIndex[key];
    }
    const activeKeep = Object.entries(userSessions).find(
      ([, session]) => normalizeEmail(session?.user?.email) === keepEmail && session?.session?.isActive
    );
    if (activeKeep) {
      activeSessionIndex[keepEmail] = activeKeep[0];
    }
  }

  storage.userSessions = userSessions;
  storage.activeSessionIndex = activeSessionIndex;
  if (storage.metadata && typeof storage.metadata === 'object') {
    storage.metadata.lastUpdated = new Date().toISOString();
    storage.metadata.totalSessions = Object.keys(userSessions).length;
    storage.metadata.activeSessionCount = Object.values(userSessions).filter(
      session => session?.session?.isActive === true
    ).length;
  }

  if (JSON.stringify(data) !== before) {
    changeFile(filePath, before, data, 'clean_unified_oauth_store', {
      removedSessions,
      remainingEmails: [...collectEmails(userSessions)],
      activeSessionIndex,
    });
  } else {
    report.skippedFiles.push({ file: filePath, reason: 'no_matching_oauth_sessions' });
  }
};

const cleanAuthCredentialsStore = filePath => {
  if (!fs.existsSync(filePath)) {
    report.skippedFiles.push({ file: filePath, reason: 'missing' });
    return;
  }
  const data = readJson(filePath);
  if (!data || typeof data !== 'object' || Array.isArray(data)) {
    report.skippedFiles.push({ file: filePath, reason: 'unsupported_json_shape' });
    return;
  }
  const before = JSON.stringify(data);
  const credentials = data.credentials && typeof data.credentials === 'object' ? data.credentials : data;

  for (const [userId, connections] of Object.entries({ ...credentials })) {
    if (!Array.isArray(connections)) {
      if (containsEmail(connections, shouldRemoveEmail)) {
        delete credentials[userId];
      }
      continue;
    }
    const kept = connections.filter(connection => !containsEmail(connection, shouldRemoveEmail));
    if (kept.length === 0) {
      delete credentials[userId];
    } else {
      credentials[userId] = kept;
    }
  }

  if (JSON.stringify(data) !== before) {
    changeFile(filePath, before, data, 'clean_tool_oauth_credentials', {
      remainingEmails: [...collectEmails(data)],
    });
  } else {
    report.skippedFiles.push({ file: filePath, reason: 'no_matching_tool_oauth_credentials' });
  }
};

const cleanGeminiGoogleStores = geminiDir => {
  const accountsPath = path.join(geminiDir, 'google_accounts.json');
  const credsPath = path.join(geminiDir, 'oauth_creds.json');
  if (!fs.existsSync(accountsPath)) {
    return;
  }
  const accounts = readJson(accountsPath);
  const activeEmail = normalizeEmail(accounts?.active);
  const oldEmails = Array.isArray(accounts?.old) ? accounts.old.map(normalizeEmail).filter(Boolean) : [];
  const emails = [activeEmail, ...oldEmails].filter(Boolean);
  const shouldRemoveAccount = emails.some(email => shouldRemoveEmail(email));
  const noKeptAccount = enforceOnlyKept && !emails.some(email => keepEmails.has(email));
  if (!shouldRemoveAccount && !noKeptAccount) {
    report.skippedFiles.push({ file: accountsPath, reason: 'gemini_account_allowed' });
    return;
  }
  const next = {
    ...accounts,
    active: keepEmails.has(activeEmail) ? accounts.active : null,
    old: oldEmails.filter(email => keepEmails.has(email)),
  };
  changeFile(accountsPath, accounts, next, 'clean_gemini_google_accounts', { previousEmails: emails });
  if (!next.active && fs.existsSync(credsPath)) {
    removeFile(credsPath, 'remove_gemini_oauth_creds_for_removed_google_account');
  }
};

const cleanManagedAccountStores = accountsRoot => {
  if (!fs.existsSync(accountsRoot)) {
    report.skippedFiles.push({ file: accountsRoot, reason: 'missing' });
    return;
  }
  for (const entry of fs.readdirSync(accountsRoot, { withFileTypes: true })) {
    if (scopedDeviceId && entry.name !== scopedDeviceId) continue;
    if (!entry.isDirectory()) {
      continue;
    }
    const filePath = path.join(accountsRoot, entry.name, 'accounts.json');
    if (!fs.existsSync(filePath)) {
      continue;
    }
    let parsed = null;
    try {
      parsed = readJson(filePath);
    } catch {
      report.skippedFiles.push({ file: filePath, reason: 'not_json' });
      continue;
    }
    const emails = [...collectEmails(parsed)];
    const hasKeptEmail = emails.some(email => keepEmails.has(email));
    const hasRemovedEmail = emails.some(email => shouldRemoveEmail(email));
    if (hasRemovedEmail && !hasKeptEmail) {
      removeFile(filePath, 'remove_managed_account_store_for_removed_email');
      try {
        const remaining = fs.readdirSync(path.dirname(filePath));
        if (remaining.length === 0 && !dryRun) {
          fs.rmdirSync(path.dirname(filePath));
        }
      } catch {
        // Best effort cleanup of now-empty per-device directory.
      }
      continue;
    }
    if (!hasRemovedEmail) {
      report.skippedFiles.push({ file: filePath, reason: 'managed_account_store_allowed' });
      continue;
    }

    const before = JSON.stringify(parsed);
    for (const collectionKey of ['accounts', 'providerAccounts']) {
      const collection = parsed?.[collectionKey];
      if (!collection || typeof collection !== 'object') {
        continue;
      }
      if (Array.isArray(collection)) {
        parsed[collectionKey] = collection.filter(record => !containsEmail(record, shouldRemoveEmail));
        continue;
      }
      for (const [key, value] of Object.entries({ ...collection })) {
        if (shouldRemoveEmail(key) || containsEmail(value, shouldRemoveEmail)) {
          delete collection[key];
        }
      }
    }
    if (JSON.stringify(parsed) !== before) {
      changeFile(filePath, before, parsed, 'clean_managed_account_store', {
        previousEmails: emails,
        remainingEmails: [...collectEmails(parsed)],
      });
    }
  }
};

const maybeRemoveOpaqueCliAuth = filePath => {
  if (!fs.existsSync(filePath)) {
    return;
  }
  let parsed = null;
  try {
    parsed = readJson(filePath);
  } catch {
    report.skippedFiles.push({ file: filePath, reason: 'not_json' });
    return;
  }
  const emails = [...collectEmails(parsed)];
  if (emails.some(email => shouldRemoveEmail(email))) {
    removeFile(filePath, 'remove_cli_auth_file_for_removed_email');
    return;
  }
  if (enforceOnlyKept && emails.length > 0 && !emails.some(email => keepEmails.has(email))) {
    removeFile(filePath, 'remove_cli_auth_file_without_kept_email');
    return;
  }
  report.skippedFiles.push({ file: filePath, reason: 'cli_auth_allowed_or_opaque' });
};

const findBrowserProfileRoots = () => {
  const candidates = [
    path.join(os.homedir(), 'Library', 'Application Support', 'Google', 'Chrome'),
    path.join(os.homedir(), 'Library', 'Application Support', 'Chromium'),
    path.join(os.homedir(), '.config', 'google-chrome'),
    path.join(os.homedir(), '.config', 'chromium'),
  ];
  return candidates.filter(candidate => fs.existsSync(candidate) && fs.statSync(candidate).isDirectory());
};

const removeMatchingEmailStrings = value => {
  if (typeof value === 'string') {
    return shouldRemoveEmail(value) ? null : value;
  }
  if (Array.isArray(value)) {
    return value
      .map(removeMatchingEmailStrings)
      .filter(item => item !== null && !(item && typeof item === 'object' && containsEmail(item, shouldRemoveEmail)));
  }
  if (value && typeof value === 'object') {
    for (const [key, item] of Object.entries({ ...value })) {
      if (shouldRemoveEmail(key) || containsEmail(item, shouldRemoveEmail)) {
        delete value[key];
        continue;
      }
      value[key] = removeMatchingEmailStrings(item);
      if (value[key] === null) {
        delete value[key];
      }
    }
  }
  return value;
};

const cleanBrowserJsonFile = filePath => {
  if (!fs.existsSync(filePath)) {
    return;
  }
  let data = null;
  try {
    data = readJson(filePath);
  } catch {
    report.skippedFiles.push({ file: filePath, reason: 'browser_json_not_json' });
    return;
  }
  const before = JSON.stringify(data);

  if (Array.isArray(data.account_info)) {
    data.account_info = data.account_info.filter(account => !shouldRemoveEmail(account?.email));
  }

  if (data.profile?.info_cache && typeof data.profile.info_cache === 'object') {
    for (const profileInfo of Object.values(data.profile.info_cache)) {
      if (profileInfo && typeof profileInfo === 'object' && shouldRemoveEmail(profileInfo.user_name)) {
        delete profileInfo.user_name;
      }
    }
  }

  if (data.autofill && typeof data.autofill === 'object') {
    removeMatchingEmailStrings(data.autofill);
  }

  if (JSON.stringify(data) !== before) {
    changeFile(filePath, before, data, 'clean_browser_profile_json_email_metadata', {
      remainingEmails: [...collectEmails(data)],
    });
  } else {
    report.skippedFiles.push({ file: filePath, reason: 'no_matching_browser_json_email_metadata' });
  }
};

const sqliteQuote = value => `'${String(value).replaceAll("'", "''")}'`;

const runSqliteCleanup = (filePath, statements, reason) => {
  if (!fs.existsSync(filePath) || statements.length === 0) {
    return;
  }
  const sqliteCheck = spawnSync('sqlite3', ['-version'], { encoding: 'utf8' });
  if (sqliteCheck.status !== 0) {
    report.skippedFiles.push({ file: filePath, reason: 'sqlite3_unavailable' });
    return;
  }
  if (dryRun) {
    report.findings.push({ file: filePath, reason, plannedStatements: statements.length });
    return;
  }
  backupFile(filePath);
  const sql = ['pragma busy_timeout=5000;', 'begin immediate;', ...statements, 'commit;'].join('\n');
  const result = spawnSync('sqlite3', [filePath], { input: sql, encoding: 'utf8' });
  if (result.status === 0) {
    report.changedFiles.push({ file: filePath, reason, details: { statementCount: statements.length } });
  } else {
    report.skippedFiles.push({
      file: filePath,
      reason: 'sqlite_cleanup_failed',
      error: String(result.stderr || result.stdout || '').slice(0, 500),
    });
  }
};

const cleanBrowserSqliteStores = profileDir => {
  const removedEmailSql = [...removeEmails, ...(enforceOnlyKept ? ['__enforce_only_kept__'] : [])];
  const autofillPredicates = [];
  const loginPredicates = [];
  for (const email of removeEmails) {
    autofillPredicates.push(`lower(value) = ${sqliteQuote(email)}`);
    loginPredicates.push(`lower(username_value) = ${sqliteQuote(email)}`);
  }
  if (enforceOnlyKept) {
    const kept = [...keepEmails].map(sqliteQuote).join(',');
    autofillPredicates.push(`lower(value) like '%@%' and lower(value) not in (${kept})`);
    loginPredicates.push(`lower(username_value) like '%@%' and lower(username_value) not in (${kept})`);
  }
  if (removedEmailSql.length === 0 || (autofillPredicates.length === 0 && loginPredicates.length === 0)) {
    return;
  }

  runSqliteCleanup(
    path.join(profileDir, 'Web Data'),
    [`delete from autofill where ${autofillPredicates.join(' or ')};`],
    'clean_browser_autofill_email_rows'
  );
  runSqliteCleanup(
    path.join(profileDir, 'Login Data'),
    [`delete from logins where ${loginPredicates.join(' or ')};`],
    'clean_browser_saved_login_email_rows'
  );

  if (includeBrowserProviderCookies) {
    const removedLocalParts = [...removeEmails]
      .map(email => email.split('@')[0])
      .filter(localPart => /^[a-z0-9._+-]+$/i.test(localPart));
    const hostPredicates = [
      `instr(lower(host_key), 'github') > 0`,
      `instr(lower(host_key), 'vercel') > 0`,
      ...removedLocalParts.map(localPart => `instr(lower(host_key), ${sqliteQuote(localPart.toLowerCase())}) > 0`),
    ];
    for (const cookiePath of [
      path.join(profileDir, 'Cookies'),
      path.join(profileDir, 'Network', 'Cookies'),
    ]) {
      runSqliteCleanup(
        cookiePath,
        [`delete from cookies where ${hostPredicates.join(' or ')};`],
        'clean_browser_provider_cookie_rows'
      );
    }
  }
};

const cleanBrowserProfiles = () => {
  for (const browserRoot of findBrowserProfileRoots()) {
    cleanBrowserJsonFile(path.join(browserRoot, 'Local State'));
    for (const entry of fs.readdirSync(browserRoot, { withFileTypes: true })) {
      if (!entry.isDirectory()) {
        continue;
      }
      const profileDir = path.join(browserRoot, entry.name);
      const preferencesPath = path.join(profileDir, 'Preferences');
      if (!fs.existsSync(preferencesPath)) {
        continue;
      }
      cleanBrowserJsonFile(preferencesPath);
      cleanBrowserSqliteStores(profileDir);
    }
  }
};

const cleanKnownStores = () => {
  if (managedAccountsOnly) {
    cleanManagedAccountStores(path.join(userData, 'managed-accounts'));
    return;
  }
  cleanUnifiedOauthStore(path.join(userData, 'oauth.json'));
  cleanAuthCredentialsStore(path.join(userData, 'auth.json'));
  cleanManagedAccountStores(path.join(userData, 'managed-accounts'));
  cleanGeminiGoogleStores(path.join(userData, '.gemini'));
  maybeRemoveOpaqueCliAuth(path.join(userData, 'codex-home', '.codex', 'auth.json'));
  maybeRemoveOpaqueCliAuth(path.join(userData, 'claude', '.credentials.json'));

  if (includeHomeCliStores) {
    cleanGeminiGoogleStores(path.join(os.homedir(), '.gemini'));
    for (const filePath of [
      path.join(os.homedir(), '.vercel', 'auth.json'),
      path.join(os.homedir(), '.vercel', 'config.json'),
      path.join(os.homedir(), '.config', 'gh', 'hosts.yml'),
      path.join(os.homedir(), '.config', 'gh', 'hosts.json'),
      path.join(os.homedir(), '.codex', 'auth.json'),
      path.join(os.homedir(), '.claude', '.credentials.json'),
    ]) {
      maybeRemoveOpaqueCliAuth(filePath);
    }
  }

  if (includeBrowserProfiles) {
    cleanBrowserProfiles();
  }
};

cleanKnownStores();

try {
  if (!dryRun && report.backups.length > 0) {
    fs.chmodSync(backupRoot, 0o700);
  }
} catch {
  // Best effort.
}

const result = {
  ...report,
  changedFileCount: report.changedFiles.length,
  removedFileCount: report.removedFiles.length,
  backupCount: report.backups.length,
};

if (jsonOnly) {
  console.log(JSON.stringify(result, null, 2));
} else {
  console.log(`OAuth cleanup ${dryRun ? 'dry run' : 'complete'}`);
  console.log(JSON.stringify(scrub(result), null, 2));
}
