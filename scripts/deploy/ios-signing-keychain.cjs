'use strict';
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const crypto = require('node:crypto');
const { spawnSync } = require('node:child_process');

const keychainPath = path.join(os.homedir(), 'Library/Keychains/aglit-ios-distribution-JXF6MR68Q8.keychain-db');
let material;
function signingMaterial() {
  if (!material) {
    const value = require('../dev/deployer-secrets.cjs').readSecretJson('aglit-ios-distribution-signing-JXF6MR68Q8');
    const certificate = new crypto.X509Certificate(Buffer.from(value.certificateDerBase64, 'base64'));
    if (value.teamId !== 'JXF6MR68Q8' || typeof value.pkcs12Password !== 'string' || !value.pkcs12Password ||
        certificate.fingerprint256.replaceAll(':', '').toLowerCase() !== value.certificateSha256.replaceAll(':', '').toLowerCase()) {
      throw Error('Provisioned iOS distribution identity is invalid; credentials withheld');
    }
    material = value;
  }
  return material;
}
function password() {
  return crypto.createHmac('sha256', signingMaterial().pkcs12Password)
    .update('aglit-ios-deploy-keychain-v1\0JXF6MR68Q8').digest('base64url');
}
function existingKeychain() {
  let stat;
  try { stat = fs.lstatSync(keychainPath); }
  catch (error) { if (error.code === 'ENOENT') return null; throw error; }
  if (!stat.isFile() || stat.isSymbolicLink() || stat.uid !== process.getuid() || (stat.mode & 0o077)) {
    throw Error('Dedicated iOS signing keychain has unsafe ownership or permissions');
  }
  return keychainPath;
}
module.exports = { keychainPath, existingKeychain, password };

if (require.main === module) {
  try {
    const [mode, outputFlag, output] = process.argv.slice(2);
    if (mode !== '--prepare' || outputFlag !== '--output-dir' || !path.isAbsolute(output || '') || !fs.statSync(output).isDirectory()) {
      throw Error('Usage: ios-signing-keychain.cjs --prepare --output-dir <existing Pipeline directory>');
    }
    existingKeychain();
    const binary = path.join(output, 'prepare-ios-signing-keychain');
    const compile = spawnSync('xcrun', ['swiftc', path.join(__dirname, 'ios-signing-keychain.swift'), '-o', binary], { encoding: 'utf8', timeout: 120000 });
    if (compile.status !== 0) throw Error('Native signing-keychain preparation could not compile');
    const value = signingMaterial();
    const result = spawnSync(binary, [], { input: JSON.stringify({ keychainPath, keychainPassword: password(),
      pkcs12Base64: value.pkcs12Base64, pkcs12Password: value.pkcs12Password,
      certificateSha256: value.certificateSha256.replaceAll(':', '').toLowerCase() }), encoding: 'utf8', timeout: 45000 });
    if (result.status !== 0) throw Error('Dedicated signing-keychain preparation failed; preserve it for inspection');
    existingKeychain();
    console.log('Dedicated iOS signing identity verified; login keychain and search list preserved');
  } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  }
}
