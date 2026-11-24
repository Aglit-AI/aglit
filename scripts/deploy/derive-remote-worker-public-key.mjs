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

const decodeBase64KeyMaterial = material => {
  const decoded = Buffer.from(material, 'base64');
  const decodedText = decoded.toString('utf8').trim();
  return decodedText.includes('BEGIN ') ? decodedText : decoded;
};

export const normalizePublicKey = material => {
  const decoded = material.includes('BEGIN ') ? material : decodeBase64KeyMaterial(material);
  const key =
    typeof decoded === 'string'
      ? crypto.createPublicKey(decoded)
      : crypto.createPublicKey({ key: decoded, format: 'der', type: 'spki' });
  return key.export({ format: 'der', type: 'spki' }).toString('base64');
};

export const derivePublicKeyFromPrivateKey = material => {
  const decoded = material.includes('BEGIN ') ? material : decodeBase64KeyMaterial(material);
  const privateKey =
    typeof decoded === 'string'
      ? crypto.createPrivateKey(decoded)
      : crypto.createPrivateKey({ key: decoded, format: 'der', type: 'pkcs8' });
  return crypto
    .createPublicKey(privateKey)
    .export({ format: 'der', type: 'spki' })
    .toString('base64');
};

const main = () => {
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

  if (publicKeyMaterial) {
    process.stdout.write(normalizePublicKey(publicKeyMaterial));
    return;
  }
  if (!privateKeyMaterial) {
    throw new Error(
      'AGLIT_REMOTE_WORKER_IDENTITY_PUBLIC_KEY is unavailable and no private key was available to derive it.'
    );
  }
  process.stdout.write(derivePublicKeyFromPrivateKey(privateKeyMaterial));
};

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main();
}
