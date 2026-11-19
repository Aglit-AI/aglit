#!/usr/bin/env node
import fs from 'node:fs';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { fileURLToPath } from 'node:url';
import { oauthProxyLibraryRelease, checkOAuthProxyExecutable } from '../../packages/host-setup-shared/src/contracts/oauth-proxy-release.cjs';
import {assertDirectory,assertFile,createPrivateDirectory} from '../../packages/host-setup-shared/src/native/oauth-proxy-filesystem.cjs';

const hash = bytes => createHash('sha256').update(bytes).digest('hex');
const fallbackStatuses = new Set([429, 500, 502, 503, 504]);
const temporaryConnectionErrors = new Set([
  'UND_ERR_CONNECT_TIMEOUT', 'UND_ERR_HEADERS_TIMEOUT', 'ECONNRESET', 'ETIMEDOUT', 'EAI_AGAIN',
]);
function canUseAlternateDownload(error) {
  return error?.name === 'TimeoutError' ||
    (error instanceof TypeError && temporaryConnectionErrors.has(error.cause?.code));
}
/** Dependency staging only. No build, signing, app launch, account or deployment. */
export async function stageOAuthProxy(directory, archiveFile) {
  const release = oauthProxyLibraryRelease.archive[`${process.platform}-${process.arch}`];
  if (!release || !path.isAbsolute(directory) || path.resolve(directory) !== directory || fs.existsSync(directory))
    throw new Error('New absolute OAuth helper directory on a supported platform required');
  const parent = path.dirname(directory); assertDirectory(parent,false);
  const working = fs.mkdtempSync(path.join(parent, '.oauth-dependency-'));
  const workingEntry=fs.lstatSync(working);
  try {
    let archive;
    if (archiveFile) {
      if (!path.isAbsolute(archiveFile)) throw new Error('Absolute cached vendor archive required');
      const stat = fs.lstatSync(archiveFile);
      if (!stat.isFile() || stat.isSymbolicLink() || stat.size > 268435456) throw new Error('Bounded vendor archive required');
      archive = fs.readFileSync(archiveFile);
    } else {
      const downloadUrl = `https://github.com/router-for-me/CLIProxyAPI/releases/download/v${oauthProxyLibraryRelease.version}/${release.name}`;
      let response;
      try {
        response = await fetch(downloadUrl, { signal: AbortSignal.timeout(60000) });
      } catch (error) {
        if (!canUseAlternateDownload(error)) throw error;
      }
      // GitHub's release download router can fail while its official asset API
      // remains available. Both transports must produce the same pinned archive.
      if (!response || fallbackStatuses.has(response.status)) {
        await response?.body?.cancel();
        const metadata = await fetch(`https://api.github.com/repos/router-for-me/CLIProxyAPI/releases/tags/v${oauthProxyLibraryRelease.version}`,
          { signal: AbortSignal.timeout(30000), headers: { Accept: 'application/vnd.github+json' } });
        if (!metadata.ok) throw new Error('Vendor archive unavailable');
        const text = await metadata.text();
        if (Buffer.byteLength(text) > 1048576) throw new Error('Bounded vendor release metadata required');
        const assets = JSON.parse(text).assets;
        const matches = Array.isArray(assets) ? assets.filter(asset => asset.name === release.name) : [];
        if (matches.length !== 1 || !Number.isSafeInteger(matches[0].id) || matches[0].id <= 0 ||
            matches[0].browser_download_url !== downloadUrl || !Number.isSafeInteger(matches[0].size) ||
            matches[0].size <= 0 || matches[0].size > 268435456) throw new Error('Pinned vendor asset required');
        response = await fetch(`https://api.github.com/repos/router-for-me/CLIProxyAPI/releases/assets/${matches[0].id}`,
          { signal: AbortSignal.timeout(60000), headers: { Accept: 'application/octet-stream' } });
        const finalUrl = new URL(response.url);
        if (finalUrl.protocol !== 'https:' || finalUrl.username || finalUrl.password ||
            !['api.github.com', 'release-assets.githubusercontent.com'].includes(finalUrl.hostname))
          throw new Error('Official vendor asset transport required');
      }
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
    const windows=process.platform==='win32',executableName=windows?'cli-proxy-api.exe':'cli-proxy-api';
    const archivePath = path.join(working, windows?'vendor.zip':'vendor.tar.gz'), staged = path.join(working, 'staged');
    fs.writeFileSync(archivePath, archive, { flag: 'wx', mode: 0o600 });
    fs.mkdirSync(staged, { mode: 0o700 });
    if(windows){
      const program=String.raw`$ErrorActionPreference='Stop';$r=[Console]::In.ReadToEnd()|ConvertFrom-Json;Add-Type -AssemblyName System.IO.Compression.FileSystem;$zip=[IO.Compression.ZipFile]::OpenRead($r.archive);try{foreach($name in @('cli-proxy-api.exe','LICENSE')){$matches=@($zip.Entries|Where-Object FullName -CEQ $name);if($matches.Count -ne 1 -or $matches[0].Length -gt 268435456){throw 'Fixed vendor entry required'};[IO.Compression.ZipFileExtensions]::ExtractToFile($matches[0],(Join-Path $r.destination $name),$false)}}finally{$zip.Dispose()}`;
      await new Promise((resolve,reject)=>{
        const child=execFile(path.win32.join(process.env.SystemRoot,'System32/WindowsPowerShell/v1.0/powershell.exe'),['-NoLogo','-NoProfile','-NonInteractive','-WindowStyle','Hidden','-Command',program],
          {timeout:30000,maxBuffer:4096,windowsHide:true},error=>error?reject(Error('Pinned Windows OAuth extraction failed')):resolve());
        child.stdin.end(JSON.stringify({archive:archivePath,destination:staged}));
      });
    }else await promisify(execFile)('/usr/bin/tar', ['-xzf', archivePath, '-C', staged, 'cli-proxy-api', 'LICENSE'],
      { timeout: 30000, maxBuffer: 4096 });
    for (const name of [executableName, 'LICENSE']) {
      const file = path.join(staged, name), stat = fs.lstatSync(file);
      if (!stat.isFile() || stat.isSymbolicLink() || stat.nlink !== 1 || (!windows&&stat.uid !== process.getuid?.()) || fs.realpathSync(file) !== file)
        throw new Error('Original extracted vendor file required');
      const bytes = fs.readFileSync(file);
      if (name === executableName) {
        if (checkOAuthProxyExecutable(bytes, `${process.platform}-${process.arch}`) !== 'vendor') throw new Error('Original vendor executable required');
      } else if (hash(bytes) !== (windows?oauthProxyLibraryRelease.windowsLicenseSha256:oauthProxyLibraryRelease.licenseSha256)) throw new Error('Pinned vendor license differs');
      if(!windows)fs.chmodSync(file, name === 'LICENSE' ? 0o644 : 0o755);
    }
    createPrivateDirectory(directory);
    for (const name of [executableName, 'LICENSE']) {
      fs.copyFileSync(path.join(staged, name), path.join(directory, name), fs.constants.COPYFILE_EXCL);
      assertFile(path.join(directory,name),false);
    }
    return { directory, version: oauthProxyLibraryRelease.version, sourceCommit: oauthProxyLibraryRelease.sourceCommit };
  } finally {
    const current=fs.lstatSync(working);
    if(current.dev!==workingEntry.dev||current.ino!==workingEntry.ino||current.isSymbolicLink()||fs.realpathSync(working)!==working||path.dirname(working)!==parent)throw Error('Original OAuth staging directory required');
    fs.rmSync(working, { recursive: true });
  }
}
if (process.argv[1] && fileURLToPath(import.meta.url) === path.resolve(process.argv[1])) {
  if (process.argv.length < 3 || process.argv.length > 4) throw new Error('Usage: stage-oauth-proxy.mjs new-absolute-directory [absolute-cached-vendor-archive]');
  console.log(JSON.stringify(await stageOAuthProxy(process.argv[2], process.argv[3])));
}
