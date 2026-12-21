// Only compiled outputs cross hosts. The release checkout supplies source policies.
import { execFileSync } from 'node:child_process';
import { createRequire } from 'node:module';
import { createHash, randomUUID } from 'node:crypto';
import { linkSync, mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { gzipSync, gunzipSync } from 'node:zlib';
import { homedir } from 'node:os';
import { dirname, join } from 'node:path';
import { verifyBuildManifest } from './deployment-bundle.mjs';

const paths = {
  src: 'packages/model-proxy-service/dist/src',
  'shared-native': 'packages/host-setup-shared/dist/native',
  'shared-built-contracts': 'packages/host-setup-shared/dist/contracts',
};
const store = '.aglit-ai/pipelines/artifacts/model-proxy-service';
const digest = bytes => createHash('sha256').update(bytes).digest('hex');

function revision(root) {
  const sha = execFileSync('git', ['rev-parse', 'HEAD'], { cwd: root, encoding: 'utf8' }).trim();
  if (!/^[a-f0-9]{40}$/.test(sha) || sha !== process.env.AGLIT_PACKAGE_CD_SOURCE_COMMIT) {
    throw Error('Expected the admitted model Pipeline revision');
  }
  return sha;
}

export function exportBuild(root) {
  const sha = revision(root);
  const manifest = verifyBuildManifest(root, sha);
  const files = {};
  for (const [name, hash] of Object.entries(manifest.files)) {
    const [prefix, ...parts] = name.split('/');
    if (!Object.hasOwn(paths, prefix)) continue;
    const data = readFileSync(join(root, paths[prefix], ...parts));
    if (digest(data) !== hash) throw Error('Model output changed while exporting');
    files[name] = data.toString('base64');
  }
  const directory = join(homedir(), store);
  mkdirSync(directory, { recursive: true, mode: 0o700 });
  const temp = join(directory, randomUUID());
  // A retry must never replace the bytes that passed Staging.
  const target = join(directory, sha + '.json.gz');
  const archive = gzipSync(JSON.stringify({ manifest, files }));
  writeFileSync(temp, archive, { flag: 'wx', mode: 0o600 });
  try {
    linkSync(temp, target);
  } catch (error) {
    if (error.code !== 'EEXIST' || !archive.equals(readFileSync(target))) throw error;
  } finally {
    rmSync(temp, { force: true });
  }
}

export function importBuild(root) {
  const sha = revision(root);
  const archive = execFileSync('/usr/bin/ssh', [
    '-oBatchMode=yes', '-oStrictHostKeyChecking=yes', '-oConnectTimeout=10',
    'aglit@' + createRequire(import.meta.url)('../../../scripts/lib/tailnet.cjs').tailnetHost('brian'), 'cat', store + '/' + sha + '.json.gz',
  ], { timeout: 90000, maxBuffer: 128 * 1024 * 1024 });
  const { manifest, files } = JSON.parse(gunzipSync(archive, { maxOutputLength: 128 * 1024 * 1024 }));
  if (manifest.sourceCommit !== sha) throw Error('Wrong model artifact revision');
  const temp = mkdtempSync(join(root, '.model-output-'));
  try {
    for (const [name, encoded] of Object.entries(files)) {
      const [prefix, ...parts] = name.split('/');
      if (!Object.hasOwn(paths, prefix) || !parts.length ||
          parts.some(part => !part || part === '.' || part === '..')) throw Error('Invalid model output path');
      const data = Buffer.from(encoded, 'base64');
      if (digest(data) !== manifest.files[name]) throw Error('Damaged model output');
      const path = join(temp, paths[prefix], ...parts);
      mkdirSync(dirname(path), { recursive: true });
      writeFileSync(path, data, { flag: 'wx' });
    }
    const manifestPath = 'packages/model-proxy-service/dist/build-source.json';
    writeFileSync(join(temp, manifestPath), JSON.stringify(manifest), { flag: 'wx' });
    verifyBuildManifest(root, sha, temp);
    for (const relative of Object.values(paths)) {
      const destination = join(root, relative);
      mkdirSync(dirname(destination), { recursive: true });
      rmSync(destination, { recursive: true, force: true });
      renameSync(join(temp, relative), destination);
    }
    renameSync(join(temp, manifestPath), join(root, manifestPath));
    verifyBuildManifest(root, sha);
  } finally {
    rmSync(temp, { recursive: true, force: true });
  }
}
