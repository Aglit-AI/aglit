import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { lstatSync, readFileSync, realpathSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { setTimeout as pause } from 'node:timers/promises';
import outputPaths from './web-output-paths.cjs';
const { outputDirectory } = outputPaths;

export const packageRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..');
export const pagesTargets = Object.freeze([
  { project: 'aglit-home', directory: 'dist', origin: 'https://aglit.ai', entry: 'website', assets: '/assets/' },
  { project: 'aglit-app', directory: 'dist-app', origin: 'https://app.aglit.ai', entry: 'app', assets: '/app-assets/' },
].map(target => Object.freeze({ ...target, directory: outputDirectory(target.entry) })));
const maximumFileBytes = 32 * 1024 * 1024;
const maximumBuildBytes = 64 * 1024 * 1024;
const publicationVerificationTimeoutMs = 120_000;
const assetRequestTimeoutMs = 10_000;
const publicationRetryIntervalMs = 2_000;
const digest = bytes => createHash('sha256').update(bytes).digest('hex');

export function releaseRevision() {
  let revision;
  try {
    revision = execFileSync('git', ['rev-parse', 'HEAD'], { cwd: packageRoot, encoding: 'utf8', timeout: 5000, stdio: ['ignore', 'pipe', 'pipe'] }).trim();
  } catch { throw new Error('Web release source is unavailable.'); }
  if (!/^[a-f0-9]{40}$/.test(revision) ||
      ['AGLIT_PACKAGE_CD_SOURCE_COMMIT', 'AGLIT_DEPLOY_SOURCE_REVISION'].some(key => process.env[key] !== undefined && process.env[key] !== revision)) {
    throw new Error('Web release source differs from the admitted revision.');
  }
  return revision;
}

function readBuiltFile(root, pathname) {
  const file = resolve(root, '.' + pathname);
  const stat = lstatSync(file);
  if (realpathSync(file) !== file || !stat.isFile() || stat.size < 1 || stat.size > maximumFileBytes) {
    throw new Error('Web entry content must be bounded regular build files.');
  }
  const bytes = readFileSync(file);
  const after = lstatSync(file);
  if (after.ino !== stat.ino || after.dev !== stat.dev || after.size !== stat.size || after.mtimeMs !== stat.mtimeMs || after.ctimeMs !== stat.ctimeMs) {
    throw new Error('Web entry content changed during its snapshot.');
  }
  return bytes;
}

const attribute = (tag, name) => tag.match(new RegExp('(?:^|\\s)' + name + '\\s*=\\s*(?:"([^"]*)"|\'([^\']*)\')', 'i'))?.slice(1).find(value => value !== undefined);

/** Snapshot the final SEO/app index, release identity and its local JS/CSS entry
 * references. No HTML rewriting or normalization participates in verification. */
export function snapshotPagesBuild(target, revision) {
  if (!pagesTargets.includes(target) || !/^[a-f0-9]{40}$/.test(revision)) throw new Error('Unknown Web deployment target.');
  const root = target.directory;
  if (root !== outputDirectory(target.entry) || realpathSync(root) !== root) throw new Error('Web output must use its canonical Pipeline directory.');
  const html = readBuiltFile(root, '/index.html');
  const release = readBuiltFile(root, '/release.json');
  if (html.length > 1024 * 1024 || release.length > 4096) throw new Error('Web entry metadata exceeds its verification bound.');
  const identity = JSON.parse(release.toString('utf8'));
  if (!identity || Object.keys(identity).sort().join(',') !== 'entry,revision,version' || identity.version !== 1 || identity.entry !== target.entry || identity.revision !== revision) {
    throw new Error('Web build identity differs from its exact source revision; build both sites first.');
  }
  const files = new Map();
  let buildBytes = 0;
  const capture = (pathname, bytes) => {
    buildBytes += bytes.length - (files.get(pathname)?.size || 0);
    if (buildBytes > maximumBuildBytes) throw new Error('Web entry content exceeds its verification budget.');
    files.set(pathname, Object.freeze({ pathname, size: bytes.length, sha256: digest(bytes) }));
    if (files.size > 64) throw new Error('Web entry asset count exceeds its verification bound.');
  };
  capture('/', html); capture('/release.json', release);
  const text = html.toString('utf8');
  if (/<base\b/i.test(text)) throw new Error('Unsupported Web entry base URL.');
  let moduleEntry = false;
  for (const [tag] of text.matchAll(/<(?:script|link)\b[^>]*>/gi)) {
    const script = /^<script\b/i.test(tag);
    const rel = (attribute(tag, 'rel') || '').toLowerCase().split(/\s+/);
    if (!script && !rel.some(value => ['stylesheet', 'modulepreload'].includes(value)) && !(rel.includes('preload') && ['script', 'style'].includes(attribute(tag, 'as')))) continue;
    const reference = attribute(tag, script ? 'src' : 'href');
    if (!reference) continue; // Inline scripts are covered by the exact index hash.
    const url = new URL(reference, target.origin + '/');
    if (url.origin !== target.origin) continue; // Third-party content is not this Pages publication.
    if (!/^(?:\.\/|\/)[A-Za-z0-9._/-]+(?:\?[A-Za-z0-9._=&-]+)?$/.test(reference) || reference.includes('..') || url.hash || !/\.(?:js|css)$/.test(url.pathname)) {
      throw new Error('Unsupported local Web entry asset reference.');
    }
    if (script && attribute(tag, 'type') === 'module' && url.pathname.startsWith(target.assets)) moduleEntry = true;
    capture(url.pathname + url.search, readBuiltFile(root, url.pathname));
  }
  if (!moduleEntry) throw new Error('Missing compiled Web module entry.');
  return Object.freeze({ target, revision, files: Object.freeze([...files.values()]) });
}

export function assertBuildUnchanged(snapshot) {
  if (releaseRevision() !== snapshot.revision || JSON.stringify(snapshotPagesBuild(snapshot.target, snapshot.revision).files) !== JSON.stringify(snapshot.files)) {
    throw new Error('Web build changed after the prepublication snapshot.');
  }
}

async function verifyFile(origin, file, deadline) {
  const response = await fetch(origin + file.pathname, {
    redirect: 'error', credentials: 'omit',
    headers: { 'Cache-Control': 'no-cache', Pragma: 'no-cache' },
    signal: AbortSignal.any([deadline, AbortSignal.timeout(assetRequestTimeoutMs)]),
  });
  if (response.status !== 200 || !response.body) { await response.body?.cancel(); throw new Error('content-unavailable'); }
  const contentType = (response.headers.get('content-type') || '').split(';')[0].trim().toLowerCase();
  const expectedTypes = file.pathname === '/' ? ['text/html'] : file.pathname === '/release.json' ? ['application/json'] : file.pathname.split('?')[0].endsWith('.css') ? ['text/css'] : ['text/javascript', 'application/javascript'];
  if (!expectedTypes.includes(contentType)) { await response.body.cancel(); throw new Error('content-type-mismatch'); }
  const hash = createHash('sha256');
  const reader = response.body.getReader();
  let size = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      size += value.length;
      if (size > file.size || size > maximumFileBytes) throw new Error('content-size-mismatch');
      hash.update(value);
    }
  } finally { await reader.cancel(); }
  if (size !== file.size || hash.digest('hex') !== file.sha256) throw new Error('content-hash-mismatch');
}

export async function verifyPagesPublication(snapshot) {
  const deadline = AbortSignal.timeout(publicationVerificationTimeoutMs);
  for (const file of snapshot.files) {
    let lastError;
    for (;;) {
      if (deadline.aborted) {
        const reason = lastError?.message ?? 'verification deadline elapsed';
        throw new Error(`Web publication unconfirmed for ${snapshot.target.project}: ${file.pathname} (${reason}). Preserve this deployment and inspect before retry.`);
      }
      try {
        await verifyFile(snapshot.target.origin, file, deadline);
        break;
      } catch (error) {
        lastError = error;
        await pause(publicationRetryIntervalMs, undefined, { signal: deadline }).catch(() => {});
      }
    }
  }
  console.log(`[web-publication] Verified ${snapshot.target.project}: ${snapshot.files.length} exact HTTPS content hashes at ${snapshot.revision.slice(0, 12)}.`);
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    if (process.argv.length !== 2) throw new Error('Run verify-deploy-build.mjs without arguments.');
    const revision = releaseRevision();
    for (const target of pagesTargets) snapshotPagesBuild(target, revision);
    console.log('[web-publication] Both builds have exact source identities and entry content.');
  } catch { console.error('Web build verification failed; build both sites from the admitted source before deployment.'); process.exitCode = 1; }
}
