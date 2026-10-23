#!/usr/bin/env node
import fs from 'node:fs';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { fileURLToPath } from 'node:url';
import { oauthProxyLibraryRelease, checkOAuthProxyExecutable } from '../../packages/host-setup-shared/src/contracts/oauth-proxy-release.cjs';

const hash = bytes => createHash('sha256').update(bytes).digest('hex');
/** Dependency staging only. No build, signing, app launch, account or deployment. */
export async function stageOAuthProxy(directory, archiveFile) {
  const release = oauthProxyLibraryRelease.archive[`${process.platform}-${process.arch}`];
  if (!release || !path.isAbsolute(directory) || path.resolve(directory) !== directory || fs.existsSync(directory))
    throw new Error('New absolute OAuth helper directory on a supported platform required');
  const parent = path.dirname(directory), entry = fs.lstatSync(parent);
  if (!entry.isDirectory() || entry.isSymbolicLink() || entry.uid !== process.getuid?.() || (entry.mode & 0o022) || fs.realpathSync(parent) !== parent)
    throw new Error('Owned canonical OAuth dependency parent required');
  const working = fs.mkdtempSync(path.join(parent, '.oauth-dependency-'));
  try {
    let archive;
    if (archiveFile) {
      if (!path.isAbsolute(archiveFile)) throw new Error('Absolute cached vendor archive required');
      const stat = fs.lstatSync(archiveFile);
      if (!stat.isFile() || stat.isSymbolicLink() || stat.size > 268435456) throw new Error('Bounded vendor archive required');
      archive = fs.readFileSync(archiveFile);
    } else {
      const response = await fetch(`https://github.com/router-for-me/CLIProxyAPI/releases/download/v${oauthProxyLibraryRelease.version}/${release.name}`,
        { signal: AbortSignal.timeout(60000) });
      if (!response.ok || Number(response.headers.get('content-length') ?? 0) > 268435456) throw new Error('Vendor archive unavailable');
      const reader = response.body?.getReader(); if (!reader) throw new Error('Vendor archive unavailable');
      const chunks = []; let size = 0;
      try {
        for (;;) { const next = await reader.read(); if (next.done) break;
          size += next.value.byteLength; if (size > 268435456) throw new Error('Vendor archive exceeds bound'); chunks.push(next.value); }
        archive = Buffer.concat(chunks);
      } finally { await reader.cancel().catch(() => undefined); }
    }
    if (hash(archive) !== release.sha256) throw new Error('Pinned vendor archive differs');
    const archivePath = path.join(working, 'vendor.tar.gz'), staged = path.join(working, 'staged');
    fs.writeFileSync(archivePath, archive, { flag: 'wx', mode: 0o600 });
    fs.mkdirSync(staged, { mode: 0o700 });
    await promisify(execFile)('/usr/bin/tar', ['-xzf', archivePath, '-C', staged, 'cli-proxy-api', 'LICENSE'],
      { timeout: 30000, maxBuffer: 4096 });
    for (const name of ['cli-proxy-api', 'LICENSE']) {
      const file = path.join(staged, name), stat = fs.lstatSync(file);
      if (!stat.isFile() || stat.isSymbolicLink() || stat.nlink !== 1 || stat.uid !== process.getuid?.() || fs.realpathSync(file) !== file)
        throw new Error('Original extracted vendor file required');
      const bytes = fs.readFileSync(file);
      if (name === 'cli-proxy-api') {
        if (checkOAuthProxyExecutable(bytes, `${process.platform}-${process.arch}`) !== 'vendor') throw new Error('Original vendor executable required');
      } else if (hash(bytes) !== oauthProxyLibraryRelease.licenseSha256) throw new Error('Pinned vendor license differs');
      fs.chmodSync(file, name === 'LICENSE' ? 0o644 : 0o755);
    }
    fs.mkdirSync(directory, { mode: 0o700 });
    for (const name of ['cli-proxy-api', 'LICENSE'])
      fs.copyFileSync(path.join(staged, name), path.join(directory, name), fs.constants.COPYFILE_EXCL);
    return { directory, version: oauthProxyLibraryRelease.version, sourceCommit: oauthProxyLibraryRelease.sourceCommit };
  } finally { fs.rmSync(working, { recursive: true, force: true }); }
}
if (process.argv[1] && fileURLToPath(import.meta.url) === path.resolve(process.argv[1])) {
  if (process.argv.length < 3 || process.argv.length > 4) throw new Error('Usage: stage-oauth-proxy.mjs new-absolute-directory [absolute-cached-vendor-archive]');
  console.log(JSON.stringify(await stageOAuthProxy(process.argv[2], process.argv[3])));
}
