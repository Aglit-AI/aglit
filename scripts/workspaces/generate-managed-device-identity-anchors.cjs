#!/usr/bin/env node
'use strict';

// Only reviewed registry IDs and SPKI digests are bundled; no routing or account metadata.
const fs = require('node:fs');
const path = require('node:path');
const { createHash, createPublicKey } = require('node:crypto');
const root = path.resolve(__dirname, '../..');
const destination = path.join(root, 'packages/crypto/src/managed-device-identity-anchors.ts');
const args = process.argv.slice(2);
if (args.length !== 1 || !['--write', '--check'].includes(args[0])) {
  throw new Error('Expected exactly --write or --check');
}
const schema = JSON.parse(fs.readFileSync(path.join(root,
  'packages/crypto/src/managed-device-identity-anchors.schema.json'), 'utf8'));
const registry = JSON.parse(fs.readFileSync(path.join(root,
  'packages/public-api/src/worker/managed-device-registry.json'), 'utf8'));
if (!Array.isArray(registry)) throw new Error('Managed registry must be an array');
const fingerprints = Object.create(null);
const seenIds = new Set();
const seenFingerprints = new Set();
for (const entry of registry) {
  if (!entry || typeof entry !== 'object' || typeof entry.rolloutEnabled !== 'boolean' ||
      typeof entry.deviceId !== 'string' || !/^[0-9a-f]{16}$/.test(entry.deviceId) ||
      seenIds.has(entry.deviceId)) throw new Error('Invalid or duplicate managed registry ID');
  seenIds.add(entry.deviceId);
  if (!entry.rolloutEnabled) continue;
  const identity = entry.deviceIdentity;
  if (!identity || identity.keyAlgorithm !== 'RSA' ||
      !Number.isSafeInteger(identity.keySize) || identity.keySize < 2048 ||
      typeof identity.publicKey !== 'string') throw new Error('Invalid managed registry identity');
  const key = createPublicKey(identity.publicKey);
  if (key.asymmetricKeyType !== 'rsa' ||
      key.asymmetricKeyDetails?.modulusLength !== identity.keySize) {
    throw new Error('Managed registry RSA strength mismatch');
  }
  const fingerprint = createHash('sha256').update(key.export({ type: 'spki', format: 'der' })).digest('hex');
  if (fingerprint !== identity.publicKeyFingerprint || seenFingerprints.has(fingerprint)) {
    throw new Error('Invalid or duplicate managed registry fingerprint');
  }
  seenFingerprints.add(fingerprint);
  fingerprints[entry.deviceId] = fingerprint;
}
const sorted = Object.fromEntries(Object.entries(fingerprints).sort(([a], [b]) => a.localeCompare(b)));
const data = { version: 1, fingerprints: sorted };
// Validate the generated closed shape against the authoritative, deliberately small schema.
if (schema.type !== 'object' || schema.additionalProperties !== false ||
    JSON.stringify(schema.required) !== JSON.stringify(['version', 'fingerprints']) ||
    Object.keys(schema.properties).sort().join(',') !== 'fingerprints,version' ||
    data.version !== schema.properties.version.const ||
    schema.properties.fingerprints.type !== 'object' ||
    schema.properties.fingerprints.additionalProperties.type !== 'string' ||
    Object.keys(sorted).length < schema.properties.fingerprints.minProperties ||
    Object.keys(sorted).length > schema.properties.fingerprints.maxProperties ||
    Object.entries(sorted).some(([id, fingerprint]) =>
      !new RegExp(schema.properties.fingerprints.propertyNames.pattern).test(id) ||
      !new RegExp(schema.properties.fingerprints.additionalProperties.pattern).test(fingerprint))) {
  throw new Error('Managed anchor schema validation failed');
}
const output = '// Generated from the reviewed managed registry by generate-managed-device-identity-anchors.cjs.\n' +
  '// An identity anchor verifies a device proof; it does not authorize account or team access.\n' +
  'export const managedDeviceIdentityAnchors = Object.freeze({\n  version: 1,\n' +
  '  fingerprints: Object.freeze(' + JSON.stringify(sorted, null, 2).split('\n').map((line, index) => index ? '  ' + line : line).join('\n') + '),\n});\n';
if (args[0] === '--check') {
  if (fs.readFileSync(destination, 'utf8') !== output) throw new Error('Bundled managed anchors differ from reviewed registry');
} else {
  fs.writeFileSync(destination, output, { flag: 'wx', mode: 0o644 });
}
process.stdout.write(JSON.stringify({ status: 'verified', anchors: Object.keys(sorted).length }) + '\n');
