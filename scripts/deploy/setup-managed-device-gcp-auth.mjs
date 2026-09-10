#!/usr/bin/env node
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import keytar from '@github/keytar';
import { KEYCHAIN_SERVICE, authConfigPath, runManagedDeviceGcloud } from './managed-device-gcloud-auth.mjs';

const project = 'peak-tide-473203-f4';
// GCP service-account IDs have a 30-character maximum.
const accountId = 'aglit-managed-device-auto';
const email = `${accountId}@${project}.iam.gserviceaccount.com`;
const roleId = 'managedDeviceSecretOperator';
const backupSecret = 'aglit-managed-device-automation-credential';
const deviceIds = ['6274c588cc041450', 'ecc0ab8810cb1ebf', '591197d57223499c', '9ebc83c5d85d7b0e'];
const secretNames = deviceIds.flatMap(id => [`aglit-managed-device-identity-${id}`, `aglit-managed-device-accounts-${id}`]);
const permissions = ['secretmanager.secrets.get', 'secretmanager.versions.access', 'secretmanager.versions.add'];
const adminEnv = { ...process.env, CLOUDSDK_CORE_DISABLE_PROMPTS: '1' };
delete adminEnv.CLOUDSDK_AUTH_CREDENTIAL_FILE_OVERRIDE;
delete adminEnv.CLOUDSDK_AUTH_ACCESS_TOKEN;
delete adminEnv.CLOUDSDK_AUTH_IMPERSONATE_SERVICE_ACCOUNT;
const admin = args => {
  try {
    return execFileSync(process.env.GCLOUD_BIN?.trim() || 'gcloud', args, {
      encoding: 'utf8', env: adminEnv, stdio: ['ignore', 'pipe', 'pipe'],
    });
  } catch (error) {
    const stderr = String(error?.stderr || '');
    const reason = /disableServiceAccountKeyCreation|serviceAccountKeyCreation/i.test(stderr)
      ? 'Organization policy forbids service-account key creation; an administrator must provide workload identity federation.'
      : stderr.includes('PERMISSION_DENIED') ? 'Administrator permission denied.' : 'Inspect the named GCP resource and administrator access.';
    // Do not propagate execFileSync Error objects with captured credential output.
    throw new Error(`GCP setup operation ${args.slice(0, 3).join(' ')} failed. ${reason}`);
  }
};

let temporary;
let createdKeyId;
try {
  if (process.platform !== 'darwin') throw new Error('Setup requires macOS Keychain on the manager Mac.');
  const activeBefore = admin(['config', 'get-value', 'account']).trim();
  if (activeBefore !== 'allen@aglit.ai') throw new Error('Setup requires Allen’s authenticated administrator profile.');
  temporary = fs.mkdtempSync(path.join(os.tmpdir(), 'aglit-gcp-auth-setup-'));
  fs.chmodSync(temporary, 0o700);
  const projectNumber = admin(['projects', 'describe', project, '--format=value(projectNumber)']).trim();
  const accounts = JSON.parse(admin(['iam', 'service-accounts', 'list', `--project=${project}`, '--format=json']));
  if (!accounts.some(account => account.email === email)) {
    admin(['iam', 'service-accounts', 'create', accountId, `--project=${project}`, '--display-name=Aglit Managed Device Automation']);
  }
  const roles = JSON.parse(admin(['iam', 'roles', 'list', `--project=${project}`, '--format=json']));
  const existingRole = roles.find(role => role.name === `projects/${project}/roles/${roleId}`);
  if (existingRole) {
    const current = JSON.parse(admin(['iam', 'roles', 'describe', roleId, `--project=${project}`, '--format=json']));
    if (JSON.stringify([...current.includedPermissions].sort()) !== JSON.stringify([...permissions].sort())) {
      throw new Error('Existing automation custom role has unexpected permissions; refusing to broaden or overwrite it.');
    }
  } else {
    admin(['iam', 'roles', 'create', roleId, `--project=${project}`, '--title=Managed Device Secret Operator',
      `--permissions=${permissions.join(',')}`, '--stage=GA']);
  }
  const resources = secretNames.map(name => `projects/${projectNumber}/secrets/${name}`);
  const condition = {
    title: 'agle_direct_reports_device_secrets_only',
    description: 'Only exact Agle, Eglit, Brian, and Miki identity/account secrets; no credential backup access.',
    expression: `resource.name in ${JSON.stringify(resources)} || ` +
      resources.map(resource => `resource.name.startsWith('${resource}/versions/')`).join(' || '),
  };
  const conditionFile = path.join(temporary, 'condition.json');
  fs.writeFileSync(conditionFile, JSON.stringify(condition), { mode: 0o600 });
  admin(['projects', 'add-iam-policy-binding', project, `--member=serviceAccount:${email}`,
    `--role=projects/${project}/roles/${roleId}`, `--condition-from-file=${conditionFile}`, '--format=none']);

  let credential = await keytar.getPassword(KEYCHAIN_SERVICE, email);
  if (!credential) {
    const keyPath = path.join(temporary, 'credential.json');
    admin(['iam', 'service-accounts', 'keys', 'create', keyPath, `--iam-account=${email}`, `--project=${project}`, '--format=none']);
    fs.chmodSync(keyPath, 0o600);
    credential = fs.readFileSync(keyPath, 'utf8');
    createdKeyId = JSON.parse(credential).private_key_id;
    // Existing credential-manager convention: Secret Manager recovery + local OS Keychain.
    const secrets = JSON.parse(admin(['secrets', 'list', `--project=${project}`, `--filter=name:${backupSecret}`, '--format=json']));
    if (!secrets.some(secret => secret.name.endsWith(`/${backupSecret}`))) {
      admin(['secrets', 'create', backupSecret, `--project=${project}`, '--replication-policy=automatic']);
    }
    admin(['secrets', 'versions', 'add', backupSecret, `--project=${project}`, `--data-file=${keyPath}`, '--format=none']);
    await keytar.setPassword(KEYCHAIN_SERVICE, email, credential);
  }
  const parsed = JSON.parse(credential);
  if (parsed.type !== 'service_account' || parsed.client_email !== email) throw new Error('Keychain credential identity mismatch.');
  const configPath = authConfigPath();
  fs.mkdirSync(path.dirname(configPath), { recursive: true, mode: 0o700 });
  fs.writeFileSync(configPath, JSON.stringify({version: 1, project, serviceAccountEmail: email,
    secretNames, keychainService: KEYCHAIN_SERVICE, backupSecret}, null, 2) + '\n', {mode: 0o600});
  fs.chmodSync(configPath, 0o600);
  // Real GCP proof. The returned secret value stays in memory and is never printed or rewritten.
  const payload = JSON.parse(runManagedDeviceGcloud(['secrets', 'versions', 'access', 'latest',
    '--secret=aglit-managed-device-identity-ecc0ab8810cb1ebf', `--project=${project}`]));
  if (payload.deviceId !== 'ecc0ab8810cb1ebf') throw new Error('Existing-secret verification returned the wrong device.');
  let unrelatedDenied = false;
  try {
    runManagedDeviceGcloud(['secrets', 'versions', 'access', 'latest',
      '--secret=aglit-managed-device-identity-17c125cde5b5f413', `--project=${project}`]);
  } catch (error) { unrelatedDenied = error.code === 'PERMISSION_DENIED'; }
  if (!unrelatedDenied) throw new Error('Unrelated-secret access was not denied; review IAM before use.');
  if (admin(['config', 'get-value', 'account']).trim() !== activeBefore) throw new Error('Personal gcloud account changed unexpectedly.');
  console.log(JSON.stringify({success: true, serviceAccount: email, permissions, secretNames,
    credentialStorage: 'macOS Keychain', recoverySecret: backupSecret,
    existingSecretAccess: true, unrelatedSecretDenied: true, personalAccountUnchanged: true}, null, 2));
} catch (error) {
  console.error(error instanceof Error ? error.message : 'Managed-device credential setup failed.');
  if (createdKeyId) console.error('A dedicated automation key was created; rerun setup to finish verification or revoke it through service-account key management.');
  process.exitCode = 1;
} finally {
  if (temporary) fs.rmSync(temporary, { recursive: true, force: true });
}
