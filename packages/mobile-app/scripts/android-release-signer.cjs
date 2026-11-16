'use strict';

const { parseEnv } = require('node:util');
const path = require('node:path');
const { execFileSync } = require('node:child_process');
const { X509Certificate } = require('node:crypto');
const secrets = require('../../../scripts/dev/deployer-secrets.cjs');
const { withPrivateFile } = require('../../../scripts/dev/deployer-file-secrets.cjs');
const { readOperatorFile } = require('../../../scripts/deploy/pipeline-operator-config.cjs');

const cleanValue = value => typeof value === 'string' && value.length > 0 &&
  value.length <= 4096 && !/[\x00-\x1f\x7f]/.test(value);
const secretName = preset => 'aglit-android-release-signing-' + preset;

function verifyCertificate(file, env, expected) {
  const executable = process.env.JAVA_HOME
    ? path.join(process.env.JAVA_HOME, 'bin', process.platform === 'win32' ? 'keytool.exe' : 'keytool')
    : 'keytool';
  try {
    const pem = execFileSync(executable, [
      '-exportcert', '-rfc', '-storetype', 'PKCS12', '-keystore', file,
      '-alias', env.ANDROID_KEY_ALIAS, '-storepass:env', 'ANDROID_KEYSTORE_PASSWORD'
    ], { env: { ...process.env, ...env }, stdio: ['ignore', 'pipe', 'pipe'], timeout: 20_000, maxBuffer: 64 * 1024 });
    // A CSR exercises the private key and key password without submitting or
    // writing anything. Exporting the certificate alone only opens the store.
    execFileSync(executable, [
      '-certreq', '-storetype', 'PKCS12', '-keystore', file, '-alias', env.ANDROID_KEY_ALIAS,
      '-storepass:env', 'ANDROID_KEYSTORE_PASSWORD', '-keypass:env', 'ANDROID_KEY_PASSWORD'
    ], { env: { ...process.env, ...env }, stdio: ['ignore', 'pipe', 'pipe'], timeout: 20_000, maxBuffer: 64 * 1024 });
    const fingerprint = new X509Certificate(pem).fingerprint256.replaceAll(':', '').toLowerCase();
    if (expected && fingerprint !== expected) throw Error('Certificate fingerprint mismatch');
    return fingerprint;
  } catch {
    throw Error('Android release keystore did not open with the configured alias and certificate.');
  }
}

function signerEnv(value) {
  if (![value?.storePassword, value?.keyPassword, value?.alias].every(cleanValue)) {
    throw Error('Android release signing bundle requires the existing passwords and key alias.');
  }
  return {
    ANDROID_KEYSTORE_PASSWORD: value.storePassword,
    ANDROID_KEY_PASSWORD: value.keyPassword,
    ANDROID_KEY_ALIAS: value.alias
  };
}

function withReleaseSigner(preset, use, required = false) {
  const name = secretName(preset);
  let value;
  try {
    value = secrets.readSecretJson(name);
  } catch (error) {
    if (error.code !== 'DEPLOYER_SECRET_NOT_FOUND' || required) throw error;
    return use(null);
  }
  const env = signerEnv(value);
  if (typeof value.pkcs12Base64 !== 'string' || !/^[a-f0-9]{64}$/.test(value.certificateSha256)) {
    throw Error('Invalid Android release signing bundle.');
  }
  const bytes = Buffer.from(value.pkcs12Base64, 'base64');
  try {
    if (bytes.length === 0 || bytes.toString('base64') !== value.pkcs12Base64) {
      throw Error('Invalid Android release keystore encoding.');
    }
    return withPrivateFile(secrets.DEFAULT_PROJECT, 'release.keystore', bytes, file => {
      verifyCertificate(file, env, value.certificateSha256);
      return use({ ...env, AGLIT_PIPELINE_REQUIRE_RELEASE_SIGNER: '1', ANDROID_RELEASE_KEYSTORE_PATH: file });
    });
  } finally {
    bytes.fill(0);
  }
}

module.exports = { withReleaseSigner };

if (require.main === module) {
  try {
    const [action, preset, file, settingsFile, ...extra] = process.argv.slice(2);
    const presets = ['development', 'staging', 'production'];
    if (extra.length || !presets.includes(preset)) throw Error('Invalid Android deploy preset.');
    if (action === 'import' && file && settingsFile && [file, settingsFile].every(path.isAbsolute)) {
      const config = readOperatorFile(settingsFile, { bound: true, optional: false, maximumBytes: 16384 });
      let settings;
      try {
        if (path.extname(settingsFile).toLowerCase() === '.json') settings = JSON.parse(config);
        else {
          const values = parseEnv(config.toString('utf8'));
          settings = {
            storePassword: values.ANDROID_KEYSTORE_PASSWORD,
            keyPassword: values.ANDROID_KEY_PASSWORD,
            alias: values.ANDROID_KEY_ALIAS
          };
        }
      } finally {
        config.fill(0);
      }
      const env = signerEnv(settings);
      const bytes = readOperatorFile(file, { bound: true, optional: false, maximumBytes: 700 * 1024 });
      try {
        const certificateSha256 = withPrivateFile(secrets.DEFAULT_PROJECT, 'release.keystore', bytes,
          staged => verifyCertificate(staged, env));
        secrets.writeSecret(secretName(preset), JSON.stringify({
          storePassword: settings.storePassword, keyPassword: settings.keyPassword, alias: settings.alias,
          pkcs12Base64: bytes.toString('base64'), certificateSha256
        }));
        console.log(JSON.stringify({ name: secretName(preset), certificateSha256 }));
      } finally {
        bytes.fill(0);
      }
    } else if (action === 'check' && !file && !settingsFile) {
      withReleaseSigner(preset, () => console.log('Android release keystore and certificate verified.'), true);
    } else {
      throw Error('Use import <preset> <private-keystore> <private-settings-file> or check <preset>.');
    }
  } catch {
    console.error('Android release signer unavailable. Check the private inputs, bound bundle and Java keytool.');
    process.exitCode = 1;
  }
}
