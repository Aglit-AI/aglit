import fs from 'node:fs';
import path from 'node:path';
const repoRoot = path.resolve(new URL('../..', import.meta.url).pathname);
export const resolveManagedDevicesSecretsRoot = () => {
  const override = process.env.AGLIT_MANAGED_DEVICES_SECRETS_ROOT?.trim();
  if (override) return path.resolve(override);
  const current = path.join(repoRoot, 'packages', 'pipeline-app', 'secrets');
  // Source renames never move or silently replace an operator's credentials.
  const existing = [current, path.join(repoRoot, 'packages', 'pipeline', 'secrets'),
    path.join(repoRoot, 'packages', 'managed-devices', 'secrets')].filter(root => fs.existsSync(root));
  if (existing.length > 1) {
    throw new Error('Multiple Pipeline secret stores exist; select AGLIT_MANAGED_DEVICES_SECRETS_ROOT explicitly');
  }
  return existing[0] ?? current;
};

export const resolveAccountRoot = () =>
  process.env.AGLIT_MANAGED_DEVICE_ACCOUNT_ROOT?.trim()
    ? path.resolve(process.env.AGLIT_MANAGED_DEVICE_ACCOUNT_ROOT.trim())
    : path.join(resolveManagedDevicesSecretsRoot(), 'accounts');

export const resolveAccountsPath = (deviceId, accountRoot = resolveAccountRoot()) =>
  path.join(accountRoot, deviceId, 'accounts.json');


export const resolveSecretProjectId = () => process.env.AGLIT_MANAGED_DEVICE_SECRET_PROJECT?.trim() || process.env.GCP_PROJECT_ID?.trim() || 'peak-tide-473203-f4';
