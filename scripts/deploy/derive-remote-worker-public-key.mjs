#!/usr/bin/env node

import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const scriptDir = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(scriptDir, '../..');

const parseEnvFile = filePath => {
  if (!fs.existsSync(filePath)) return {};
  const result = {};
  for (const line of fs.readFileSync(filePath, 'utf8').split(/\r?\n/)) {
    const match = line.match(/^([A-Z0-9_]+)=(.*)$/);
    if (!match) continue;
    let value = match[2].trim();
    if (
      value.length >= 2 &&
      ((value.startsWith('"') && value.endsWith('"')) ||
        (value.startsWith("'") && value.endsWith("'")))
    ) {
      value = value.slice(1, -1);
    }
    result[match[1]] = value;
  }
  return result;
};

const candidateFiles = [
  path.join(os.homedir(), '.aglit-ai', 'codex-proxy-secrets.env'),
  path.join(repoRoot, '.env.local'),
  path.join(repoRoot, '.env.development'),
];

let publicKeyMaterial = process.env.AGLIT_REMOTE_WORKER_IDENTITY_PUBLIC_KEY?.trim() || '';
let privateKeyMaterial = process.env.AGLIT_REMOTE_WORKER_IDENTITY_PRIVATE_KEY?.trim() || '';

for (const candidate of candidateFiles) {
  const values = parseEnvFile(candidate);
  publicKeyMaterial ||= values.AGLIT_REMOTE_WORKER_IDENTITY_PUBLIC_KEY?.trim() || '';
  privateKeyMaterial ||= values.AGLIT_REMOTE_WORKER_IDENTITY_PRIVATE_KEY?.trim() || '';
}

const normalizePublicKey = material => {
  const key = material.includes('BEGIN PUBLIC KEY')
    ? crypto.createPublicKey(material)
    : crypto.createPublicKey({
        key: Buffer.from(material, 'base64'),
        format: 'der',
        type: 'spki',
      });
  return key.export({ format: 'der', type: 'spki' }).toString('base64');
};

if (publicKeyMaterial) {
  process.stdout.write(normalizePublicKey(publicKeyMaterial));
  process.exit(0);
}

if (!privateKeyMaterial) {
  console.error(
    'AGLIT_REMOTE_WORKER_IDENTITY_PUBLIC_KEY is unavailable and no private key was available to derive it.'
  );
  process.exit(1);
}

const privateKey = privateKeyMaterial.includes('BEGIN PRIVATE KEY')
  ? crypto.createPrivateKey(privateKeyMaterial)
  : crypto.createPrivateKey({
      key: Buffer.from(privateKeyMaterial, 'base64'),
      format: 'der',
      type: 'pkcs8',
    });
process.stdout.write(
  crypto.createPublicKey(privateKey).export({ format: 'der', type: 'spki' }).toString('base64')
);
