#!/usr/bin/env node
// Dedicated machine authentication for managed-device secret operations.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

export const KEYCHAIN_SERVICE = 'ai.aglit.managed-device.gcp';
export const authConfigPath = () => path.join(os.homedir(), '.aglit-ai', 'managed-device-gcp', 'config.json');
const thisFile = fileURLToPath(import.meta.url);

export function runManagedDeviceGcloud(args) {
  const configPath = authConfigPath();
  const config = fs.existsSync(configPath) ? JSON.parse(fs.readFileSync(configPath, 'utf8')) : null;
  const env = { ...process.env, CLOUDSDK_CORE_DISABLE_PROMPTS: '1' };
  let temporary;
  try {
    if (!config) {
      throw new Error('Machine credential configuration is required.');
    }
    if (process.platform !== 'darwin' || config.version !== 1 || !config.serviceAccountEmail) {
      throw new Error('Unsupported managed-device automation credential configuration.');
    }
    // Key material travels through a private pipe, never a command argument or environment value.
    // Allow five minutes to inspect and answer the exact native Keychain dialog.
    // Under guest pressure, deferred desktop controls outlasted the two-minute
    // reader and left an expired request while the operator was still unlocking it.
    const raw = execFileSync(process.execPath, [thisFile, 'read-keychain', config.serviceAccountEmail], {
      encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], timeout: 300_000,
    });
    const credential = JSON.parse(raw);
    if (credential.type !== 'service_account' || credential.client_email !== config.serviceAccountEmail) {
      throw new Error('Managed-device Keychain credential does not match its configured identity.');
    }
    temporary = fs.mkdtempSync(path.join(os.tmpdir(), 'aglit-managed-device-gcp-'));
    fs.chmodSync(temporary, 0o700);
    const credentialPath = path.join(temporary, 'credential.json');
    fs.writeFileSync(credentialPath, raw, { mode: 0o600 });
    env.CLOUDSDK_AUTH_CREDENTIAL_FILE_OVERRIDE = credentialPath;
    // Keep token caches/config changes out of Allen's normal gcloud profile.
    env.CLOUDSDK_CONFIG = path.join(temporary, 'gcloud');
    delete env.CLOUDSDK_AUTH_ACCESS_TOKEN;
    delete env.CLOUDSDK_AUTH_IMPERSONATE_SERVICE_ACCOUNT;
    delete env.GOOGLE_APPLICATION_CREDENTIALS;
    return execFileSync(process.env.GCLOUD_BIN?.trim() || 'gcloud', args, {
      encoding: 'utf8', env, stdio: ['ignore', 'pipe', 'pipe'],
    });
  } catch (error) {
    // Child-process Error objects can contain captured secret stdout. Never propagate them.
    const denied = String(error?.stderr || '').includes('PERMISSION_DENIED');
    const keychainTimedOut = error?.code === 'ETIMEDOUT';
    const safe = new Error(config
      ? keychainTimedOut
        ? 'Managed-device Keychain credential read timed out; check that the login Keychain is unlocked before retrying. No personal-login fallback was attempted.'
        : `Managed-device automation credential operation failed${denied ? ': PERMISSION_DENIED' : ''}; no personal-login fallback was attempted.`
      : 'Managed-device gcloud operation failed; configure durable authentication with setup-managed-device-gcp-auth.mjs.');
    safe.code = keychainTimedOut ? 'MANAGED_DEVICE_KEYCHAIN_TIMEOUT' : denied ? 'PERMISSION_DENIED' : 'MANAGED_DEVICE_GCLOUD_FAILED';
    throw safe;
  } finally {
    if (temporary) fs.rmSync(temporary, { recursive: true, force: true });
  }
}

if (process.argv[1] && path.resolve(process.argv[1]) === thisFile && process.argv[2] === 'read-keychain') {
  try {
    const keytar = (await import('@github/keytar')).default;
    const value = await keytar.getPassword(KEYCHAIN_SERVICE, process.argv[3]);
    if (!value) throw new Error('Credential missing');
    process.stdout.write(value);
  } catch {
    process.stderr.write('Managed-device automation credential is unavailable in macOS Keychain.\n');
    process.exitCode = 1;
  }
}
