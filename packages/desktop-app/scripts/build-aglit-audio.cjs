'use strict';
const fs = require('node:fs');
const path = require('node:path');
const { execFileSync } = require('node:child_process');

function buildAglitAudio({ outputDirectory, development = false } = {}) {
  if (process.platform !== 'darwin') return;
  if (!outputDirectory || !path.isAbsolute(outputDirectory)) throw Error('Absolute native audio output required');
  const source = path.resolve(__dirname, '../native/aglit-audio');
  const build = path.join(source, '.build', process.arch);
  const run = (file, args) => execFileSync(file, args, { stdio: 'inherit', timeout: 600000 });
  run('cmake', ['-S', source, '-B', build, '-DCMAKE_BUILD_TYPE=Release',
    '-DCMAKE_OSX_DEPLOYMENT_TARGET=12.0', '-DCMAKE_OSX_ARCHITECTURES=' + process.arch.replace('x64', 'x86_64')]);
  // Use the existing platform lane and one compiler. Never add a separate runtime
  // or install/restart CoreAudio from the native producer.
  run('cmake', ['--build', build, '--parallel', '1']);
  const destination = path.join(outputDirectory, 'audio');
  fs.mkdirSync(destination, { recursive: true });
  const driver = path.join(destination, 'AglitAudio.driver');
  fs.cpSync(path.join(build, 'AglitAudio.driver'), driver, { recursive: true });
  const identity = require('./utils/macos-signing-identity').resolveLocalMacSigningIdentity();
  if (!identity && !development) throw Error('Company signing is required for bundled Aglit Audio');
  const sign = () => {
    const { CSC_KEYCHAIN } = require('./utils/managed-macos-signing-keychain').signingEnvironment();
    run('/usr/bin/codesign', ['--force', '--timestamp', '--sign', identity,
      ...(CSC_KEYCHAIN ? ['--keychain', CSC_KEYCHAIN] : []), driver]);
    run('/usr/bin/codesign', ['--verify', '--strict', '-R',
      '=identifier "ai.aglit.audio" and anchor apple generic and certificate leaf[subject.OU] = "JXF6MR68Q8"', driver]);
  };
  if (identity && !development) sign();
  else {
    // Dev builds must not fail on a locked keychain or a missing certificate.
    // The app only requires the company signature when it is packaged.
    try { if (!identity) throw Error('no identity'); sign(); }
    catch { run('/usr/bin/codesign', ['--force', '--sign', '-', driver]); }
  }
  return driver;
}
module.exports = { buildAglitAudio };
