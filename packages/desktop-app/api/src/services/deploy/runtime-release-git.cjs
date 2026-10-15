'use strict';
const fs = require('node:fs');
const path = require('node:path');
const { spawn } = require('node:child_process');
const crypto = require('node:crypto');
const { MAX_BYTES, MANIFEST, sha, readEnvelope, assertBaseline, stageRuntimeFiles, verifyRuntimeDirectory, privateSubdirectory } = require('./runtime-release.cjs');
const { resolvePortableGit } = require('./portable-runtime-git.cjs');

function gitFeed(value) {
  const url = new URL(value);
  const ref = url.hash.slice(1);
  if (url.protocol !== 'https:' || url.hostname !== 'github.com' || url.port || url.username || url.password || url.search ||
      !/^\/[A-Za-z0-9_-]+\/[A-Za-z0-9_.-]+\.git$/.test(url.pathname) ||
      !/^[A-Za-z0-9_-]+(?:\/[A-Za-z0-9_-]+)*$/.test(ref)) throw Error('Runtime feed must be a GitHub repository and branch');
  url.hash = '';
  return { repository: url.href, ref };
}
function parseRuntimePointer(value, repository) {
  if (!value || typeof value !== 'object' || Array.isArray(value) ||
      Object.keys(value).sort().join(',') !== 'arch,baselineFingerprint,commit,platform,ref,sha256,source,url,version' ||
      value.version !== 1 || !/^[a-f0-9]{40}$/.test(value.source || '') || !/^[a-f0-9]{40}$/.test(value.commit || '') ||
      !/^[a-f0-9]{64}$/.test(value.sha256 || '') || !/^[a-f0-9]{64}$/.test(value.baselineFingerprint || '') ||
      !['darwin', 'win32', 'linux'].includes(value.platform) || !['arm64', 'x64'].includes(value.arch)) throw Error('Invalid Git runtime candidate');
  const feed = gitFeed(value.url + '#' + value.ref);
  if (feed.repository !== repository) throw Error('Runtime repository differs from enrolled GitHub source');
  return value;
}
function git(args, cwd, { signal, input, quotaRoot, nativeRoot, baseline, portableNativeGit, publisher, maxBytes = 2 * 1024 * 1024 } = {}) {
  if (publisher && (Object.keys(publisher).sort().join(',') !== 'askpass,githubExecutable' ||
      !['askpass', 'githubExecutable'].every(key => typeof publisher[key] === 'string' && path.isAbsolute(publisher[key])))) {
    throw Error('Closed CI publisher executable paths required');
  }
  return new Promise((resolve, reject) => {
    const portable = nativeRoot ? portableNativeGit || resolvePortableGit(nativeRoot, baseline) : undefined;
    portable?.assertCurrent();
    const environment = { ...process.env };
    if (portable) for (const key of Object.keys(environment)) if (key.startsWith('GIT_') || key.startsWith('DYLD_') || key === 'LD_LIBRARY_PATH') delete environment[key];
    // No repository hooks, credential prompts, submodules, LFS or checkout filters.
    const child = spawn(portable?.executable || 'git', ['-c', 'core.hooksPath=' + (process.platform === 'win32' ? 'NUL' : '/dev/null'), '-c', 'gc.auto=0', '-c', 'pack.threads=1',
      '-c', 'http.lowSpeedLimit=1024', '-c', 'http.lowSpeedTime=30', '-c', 'http.sslVerify=true', '-c', 'credential.helper=', '-c', 'protocol.file.allow=never', ...args], {
      cwd, env: { ...environment, ...portable?.env, ...(publisher ? { GIT_ASKPASS: publisher.askpass,
        AGLIT_RUNTIME_GITHUB_EXECUTABLE: publisher.githubExecutable } : {}),
        GIT_TERMINAL_PROMPT: '0', GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: process.platform === 'win32' ? 'NUL' : '/dev/null' },
      stdio: [input ? 'pipe' : 'ignore', 'pipe', 'pipe'], signal,
    });
    if (input) { child.stdin.on('error', () => {}); child.stdin.end(input); }
    let size = 0, failure; const chunks = [];
    const quotaTimer = quotaRoot ? setInterval(() => { try { cacheSize(quotaRoot); }
      catch (error) { failure = error; child.kill(); } }, 250) : null;
    const timer = setTimeout(() => { failure = Error('Git runtime operation exceeded 60 seconds'); child.kill(); }, 60000);
    child.stdout.on('data', bytes => { size += bytes.length; if (size > maxBytes) { failure = Error('Git runtime output exceeds its budget'); child.kill(); } else chunks.push(bytes); });
    child.stderr.on('data', () => {}); // Never print transport credentials or remote content.
    child.on('error', error => { clearTimeout(timer); if (quotaTimer) clearInterval(quotaTimer); reject(error); });
    child.on('close', code => { clearTimeout(timer); if (quotaTimer) clearInterval(quotaTimer); if (failure || code !== 0) reject(failure || Error('GitHub runtime operation failed')); else resolve(Buffer.concat(chunks)); });
  });
}
function cacheSize(root) {
  let total = 0;
  const visit = directory => { for (const item of fs.readdirSync(directory, { withFileTypes: true })) {
    const file = path.join(directory, item.name);
    if (item.isSymbolicLink()) throw Error('Git runtime cache contains a link');
    if (item.isDirectory()) visit(file); else if (item.isFile()) total += fs.statSync(file).size;
    else throw Error('Invalid Git runtime cache file');
    if (total > 3 * MAX_BYTES) throw Error('Git runtime cache exceeds 384 MiB; owner cleanup required');
  } };
  visit(root); return total;
}
async function fetchRuntimeGitUnlocked(options) {
  const feed = gitFeed(options.feedUrl);
  const pointer = options.pointer ? parseRuntimePointer(options.pointer, feed.repository) : null;
  privateSubdirectory(options.profileRoot, options.directory);
  if (fs.lstatSync(options.directory).isSymbolicLink()) throw Error('Runtime storage must not be a link');
  const cache = path.join(fs.realpathSync(options.directory), 'github-' + sha(Buffer.from(feed.repository)).slice(0, 16));
  if (!fs.existsSync(cache)) { fs.mkdirSync(cache, { mode: 0o700 }); await git(['init', '--bare', '.'], cache, options); }
  if (fs.lstatSync(cache).isSymbolicLink() || fs.realpathSync(cache) !== cache) throw Error('Invalid Git runtime cache');
  cacheSize(cache);
  // A shallow fetch retains Git's blob reuse without accumulating source history.
  const ref = pointer?.ref || feed.ref;
  await git(['fetch', '--no-tags', '--no-recurse-submodules', '--depth=1', feed.repository,
    '+refs/heads/' + ref + ':refs/runtime/candidate'], cache, { ...options, quotaRoot: cache });
  cacheSize(cache);
  const commit = (await git(['rev-parse', 'refs/runtime/candidate^{commit}'], cache, options)).toString().trim();
  if (!/^[a-f0-9]{40}$/.test(commit) || pointer && commit !== pointer.commit) throw Error('Git runtime candidate moved');
  const envelopeBytes = await git(['show', commit + ':' + MANIFEST], cache, options);
  const envelope = readEnvelope(envelopeBytes, options.publicKey), manifest = envelope.manifest;
  assertBaseline(manifest, options.baseline);
  if (pointer && (sha(envelopeBytes) !== pointer.sha256 || manifest.source !== pointer.source ||
      manifest.baselineFingerprint !== pointer.baselineFingerprint || manifest.platform !== pointer.platform || manifest.arch !== pointer.arch)) throw Error('Git runtime receipt mismatch');
  if (options.currentSource === manifest.source) return { manifest, commit };
  const tree = (await git(['ls-tree', '-rz', '--full-tree', commit], cache, options)).toString().split('\0').filter(Boolean);
  const names = [];
  for (const record of tree) {
    const match = /^100644 blob [a-f0-9]{40}\t(.+)$/.exec(record);
    if (!match) throw Error('Runtime Git tree must contain ordinary files only');
    names.push(match[1]);
  }
  const expected = [MANIFEST, ...manifest.files.map(file => file.path)].sort();
  if (JSON.stringify(names.sort()) !== JSON.stringify(expected)) throw Error('Git runtime contains unexpected files');
  // One git process reads the entire file set; thousands of process launches
  // would erase the latency advantage on Windows.
  const total = manifest.files.reduce((sum, file) => sum + file.bytes, 0);
  const batch = await git(['cat-file', '--batch'], cache, { ...options,
    input: manifest.files.map(file => commit + ':' + file.path).join('\n') + '\n',
    maxBytes: total + manifest.files.length * 128 });
  let offset = 0;
  const files = manifest.files.map(file => {
    const newline = batch.indexOf(10, offset);
    if (newline < offset || newline - offset > 120) throw Error('Invalid Git blob header');
    const header = /^([a-f0-9]{40}) blob (\d+)$/.exec(batch.subarray(offset, newline).toString());
    if (!header || Number(header[2]) !== file.bytes) throw Error('Git runtime blob length mismatch');
    offset = newline + 1;
    const data = batch.subarray(offset, offset + file.bytes); offset += file.bytes;
    if (batch[offset++] !== 10 || data.length !== file.bytes || sha(data) !== file.sha256) throw Error('Git runtime file checksum mismatch');
    return { ...file, data };
  });
  if (offset !== batch.length) throw Error('Unexpected Git runtime bytes');
  const staged = stageRuntimeFiles({ inspected: { envelope, envelopeBytes, files }, directory: path.join(options.directory, 'releases'),
    publicKey: options.publicKey, baseline: options.baseline, nativeRoot: options.nativeRoot, profileRoot: options.profileRoot });
  const maintain = async () => {
    await git(['reflog', 'expire', '--expire=now', '--all'], cache, options);
    await git(['gc', '--prune=now'], cache, { ...options, quotaRoot: cache });
  };
  if (!options.deferMaintenance) await maintain();
  return { ...staged, commit, cacheBytes: cacheSize(cache), applicationBytes: total,
    ...(options.deferMaintenance ? { maintainCache: async () => {
      // Fetching releases the staging claim. Reacquire exclusive custody before
      // cleanup; another fetch must never race pruning its newly fetched objects.
      privateSubdirectory(options.profileRoot, options.directory);
      const release = claimFetch(options.directory);
      try {
        if (fs.lstatSync(cache).isSymbolicLink() || fs.realpathSync(cache) !== cache) throw Error('Invalid Git runtime cache');
        cacheSize(cache);
        await maintain();
      } finally { release(); }
    } } : {}),
  };
}
function deadPid(pid) {
  if (!Number.isSafeInteger(pid) || pid < 1) return false;
  try { process.kill(pid, 0); return false; }
  catch (error) { return error.code === 'ESRCH'; }
}
function claimFetch(directory) {
  const lock = path.join(directory, '.fetch-owner');
  const owner = { version: 1, pid: process.pid, nonce: crypto.randomBytes(16).toString('hex'), createdAt: Date.now() };
  try { fs.mkdirSync(lock, { mode: 0o700 }); }
  catch (error) {
    if (error.code !== 'EEXIST') throw error;
    const file = path.join(lock, 'owner.json');
    const stat = fs.lstatSync(file);
    if (fs.lstatSync(lock).isSymbolicLink() || !stat.isFile() || stat.isSymbolicLink() || stat.size > 1024 ||
        process.platform !== 'win32' && (stat.uid !== process.getuid() || stat.mode & 0o077)) throw Error('Unverified runtime fetch ownership; defer update');
    const prior = JSON.parse(fs.readFileSync(file, 'utf8'));
    if (Object.keys(prior).sort().join(',') !== 'createdAt,nonce,pid,version' || prior.version !== 1 ||
        !/^[a-f0-9]{32}$/.test(prior.nonce || '') || !Number.isSafeInteger(prior.createdAt) ||
        prior.createdAt > Date.now() || !deadPid(prior.pid)) throw Error('Another runtime fetch is active; defer update');
    // Rename the exact dead-owner claim before replacing it. Concurrent claimants
    // can never remove the new owner's directory.
    const retired = path.join(directory, '.dead-fetch-' + prior.nonce);
    fs.renameSync(lock, retired);
    // Retain the small nonempty tombstone: a delayed competing claimant cannot
    // rename a replacement live owner over this already occupied nonce slot.
    fs.mkdirSync(lock, { mode: 0o700 });
  }
  try { fs.writeFileSync(path.join(lock, 'owner.json'), JSON.stringify(owner), { flag: 'wx', mode: 0o600 }); }
  catch (error) { fs.rmdirSync(lock); throw error; }
  return () => {
    const file = path.join(lock, 'owner.json');
    try { const actual = JSON.parse(fs.readFileSync(file, 'utf8'));
      if (actual.nonce === owner.nonce && actual.pid === process.pid) { fs.unlinkSync(file); fs.rmdirSync(lock); }
    } catch { /* Unknown/replaced ownership requires inspection, never force removal. */ }
  };
}
function reclaimRuntimeDirectories(options) {
  const directory = path.join(options.directory, 'releases');
  if (!fs.existsSync(directory)) return 0;
  if (fs.lstatSync(directory).isSymbolicLink()) throw Error('Runtime release storage must not be a link');
  const root = fs.realpathSync(directory);
  const retained = new Set(options.retainedPaths.map(value => path.resolve(value)));
  let reclaimed = 0;
  for (const entry of fs.readdirSync(root, { withFileTypes: true })) {
    if (!entry.isDirectory() || !/^[a-f0-9]{64}$/.test(entry.name)) continue;
    const candidate = path.join(root, entry.name), stat = fs.lstatSync(candidate);
    if (retained.has(candidate) || Date.now() - stat.mtimeMs < 10 * 60 * 1000 ||
        options.processReferences.some(command => command.replace(/\\/g, '/').toLowerCase().includes(candidate.replace(/\\/g, '/').toLowerCase()))) continue;
    // Only verified code in this supervisor's exact cache may be reclaimed.
    // Unrecognized directories, active processes and retained rollback bytes stay.
    try { verifyRuntimeDirectory(candidate, options.publicKey, options.baseline, options.nativeRoot, options.profileRoot); }
    catch { continue; }
    fs.rmSync(candidate, { recursive: true }); reclaimed++;
  }
  return reclaimed;
}
async function fetchRuntimeGit(options) {
  if (!options.nativeRoot || !path.isAbsolute(options.nativeRoot)) throw Error('Guest Git updates require an admitted portable native baseline');
  // Native files are hashed once per fetch, with named-identity checks before
  // each process; do not reread a whole MinGit DLL closure for every Git command.
  options = { ...options, portableNativeGit: resolvePortableGit(options.nativeRoot, options.baseline) };
  privateSubdirectory(options.profileRoot, options.directory);
  if (fs.lstatSync(options.directory).isSymbolicLink()) throw Error('Runtime storage must not be a link');
  const release = claimFetch(options.directory);
  try { if (options.reclaim) await options.reclaim(); return await fetchRuntimeGitUnlocked(options); }
  finally { release(); }
}
module.exports = { gitFeed, parseRuntimePointer, git, fetchRuntimeGit, claimFetch, reclaimRuntimeDirectories };
