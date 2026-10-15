#!/usr/bin/env node
'use strict';

// Run on the authorized native builder after final signing. This never downloads,
// installs, signs, publishes, or substitutes another physical device's artifact.
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const { execFile } = require('node:child_process');
const { promisify } = require('node:util');
const run = promisify(execFile);
const { MANIFEST, MAX_BYTES, walk, heldBytes, sha, parseManifest, assertNativeTarget, assertPublicCertificateBundle, portableGitEnvironment, verifyPortableGit } = require('../api/src/services/deploy/portable-runtime-git.cjs');

async function qualifyPortableGit(options) {
  if (!options || Object.keys(options).sort().join(',') !== 'arch,caPath,execPath,gitPath,httpsRepository,platform,provenance,root' ||
      !path.isAbsolute(options.root) || options.platform !== process.platform || options.arch !== process.arch ||
      fs.realpathSync(options.root) !== options.root || fs.existsSync(path.join(options.root, MANIFEST))) throw Error('Fresh actual native portable Git root required');
  const files = []; let total = 0;
  for (const name of walk(options.root)) {
    const bytes = heldBytes(path.join(options.root, name)); total += bytes.length;
    if (name === 'ucrt64/etc/ssl/cert.pem' || name === options.caPath) assertPublicCertificateBundle(bytes);
    if (total > MAX_BYTES) throw Error('Portable Git byte budget exceeded');
    files.push({ path: name, bytes: bytes.length, sha256: sha(bytes) });
  }
  const value = { kind: 'aglit-portable-git-v1', version: 1, platform: options.platform, arch: options.arch,
    gitPath: options.gitPath, execPath: options.execPath, caPath: options.caPath, files, provenance: options.provenance,
    qualification: { httpsRepository: options.httpsRepository, gitVersion: 'git version 0.0', result: 'passed' } };
  // Validate all closed paths and provenance before invoking any native binary.
  parseManifest(value);
  for (const name of [value.gitPath, value.execPath + '/git-remote-http' + (value.platform === 'win32' ? '.exe' : ''), value.execPath + '/git-remote-https' + (value.platform === 'win32' ? '.exe' : '')]) {
    assertNativeTarget(heldBytes(path.join(options.root, name)), value.platform, value.arch);
  }
  const home = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'aglit-portable-git-probe-')));
  fs.chmodSync(home, 0o700);
  const environment = { ...process.env };
  for (const key of Object.keys(environment)) if (key.startsWith('GIT_') || key.startsWith('DYLD_') || key === 'LD_LIBRARY_PATH') delete environment[key];
  Object.assign(environment, portableGitEnvironment(options.root, value), { HOME: home, USERPROFILE: home, XDG_CONFIG_HOME: home });
  const executable = path.join(options.root, value.gitPath);
  let writtenManifest;
  const safeArgs = args => ['-c', 'gc.auto=0', '-c', 'http.sslVerify=true', '-c', 'core.hooksPath=' + (process.platform === 'win32' ? 'NUL' : '/dev/null'), ...args];
  const invoke = args => run(executable, safeArgs(args), { cwd: home, env: environment, timeout: 60000, maxBuffer: 65536, windowsHide: true });
  try {
    const version = (await invoke(['--version'])).stdout.trim();
    value.qualification.gitVersion = version;
    parseManifest(value);
    const heads = (await invoke(['-c', 'credential.helper=', '-c', 'protocol.file.allow=never', 'ls-remote', '--heads', options.httpsRepository])).stdout;
    const head = heads.split('\n').map(line => line.trim().match(/^([a-f0-9]{40})\s+(refs\/heads\/[A-Za-z0-9_/-]+)$/)).find(Boolean);
    if (!head) throw Error('Qualification requires an actual nonempty public probe repository');
    const cache = path.join(home, 'bare'); fs.mkdirSync(cache, { mode: 0o700 });
    await invoke(['init', '--bare', cache]);
    const inCache = args => run(executable, safeArgs(args), { cwd: cache, env: environment, timeout: 60000, maxBuffer: 65536, windowsHide: true });
    await inCache(['-c', 'credential.helper=', '-c', 'protocol.file.allow=never', 'fetch', '--no-tags', '--no-recurse-submodules', '--depth=1', options.httpsRepository, head[2] + ':refs/qualification']);
    const fetched = (await inCache(['rev-parse', 'refs/qualification^{commit}'])).stdout.trim();
    if (fetched !== head[1]) throw Error('Public probe head changed during qualification');
    await inCache(['cat-file', '-p', fetched]);
    // Qualifying may not change the admitted native closure or add ambient files.
    if (JSON.stringify(walk(options.root)) !== JSON.stringify(files.map(file => file.path))) throw Error('Portable Git closure changed during probe');
    for (const file of files) { const bytes = heldBytes(path.join(options.root, file.path)); if (bytes.length !== file.bytes || sha(bytes) !== file.sha256) throw Error('Portable Git bytes changed during probe'); }
    const output = path.join(options.root, MANIFEST), bytes = Buffer.from(JSON.stringify(value) + '\n');
    fs.writeFileSync(output, bytes, { flag: 'wx', mode: 0o644 });
    writtenManifest = { path: output, stat: fs.lstatSync(output) };
    verifyPortableGit(options.root, sha(bytes));
    return { kind: value.kind, platform: value.platform, arch: value.arch, runtimeGitManifestSha256: sha(bytes),
      gitVersion: version, fileCount: files.length, bytes: total, httpsQualified: true };
  } catch {
    if (writtenManifest) {
      const current = fs.lstatSync(writtenManifest.path);
      if (current.dev === writtenManifest.stat.dev && current.ino === writtenManifest.stat.ino) fs.unlinkSync(writtenManifest.path);
    }
    throw Error('Actual isolated portable Git HTTPS qualification failed');
  }
  finally { fs.rmSync(home, { recursive: true, force: true }); }
}

if (require.main === module) {
  const args = process.argv.slice(2);
  if (args.length !== 1 || !path.isAbsolute(args[0])) throw Error('Supply one absolute closed qualification input JSON path');
  qualifyPortableGit(JSON.parse(fs.readFileSync(args[0], 'utf8'))).then(receipt => process.stdout.write(JSON.stringify(receipt) + '\n'))
    .catch(() => { process.stderr.write('Portable Git qualification failed; no receipt accepted.\n'); process.exitCode = 1; });
}
module.exports = { qualifyPortableGit };
