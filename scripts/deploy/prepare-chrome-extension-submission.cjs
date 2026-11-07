'use strict';
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const {execFileSync} = require('node:child_process');
const {prepare} = require('../../packages/chrome-extension/managed-unpacked.cjs');
const output = process.argv[2];
if (process.argv.length !== 3 || !path.isAbsolute(output || '') || fs.existsSync(output)) {
  throw Error('Supply a new absolute submission directory under the configured Pipeline output directory');
}
const repo = path.resolve(__dirname, '../..');
fs.mkdirSync(output, {recursive:true, mode:0o700});
const extension = prepare(path.join(repo,'packages/chrome-extension'),path.join(output,'prepared'),false);
const identity = require('../../packages/chrome-extension/store-identity.json');
const manifestFile = path.join(extension.path, 'manifest.json');
const manifest = JSON.parse(fs.readFileSync(manifestFile));
manifest.key = identity.publicKey;
fs.writeFileSync(manifestFile, JSON.stringify(manifest, null, 2) + '\n');
const archive = path.join(output,'aglit-extension-'+extension.version+'.zip');
const entries = [];
function inventory(directory, relative = '') {
  for (const name of fs.readdirSync(directory).sort()) {
    const file = path.join(directory,name), entry = path.posix.join(relative,name), stat = fs.lstatSync(file);
    if (stat.isSymbolicLink()) throw Error('Unexpected link in browser package');
    if (stat.isDirectory()) inventory(file,entry);
    else if (stat.isFile()) {
      const bytes = fs.readFileSync(file);
      entries.push({path:entry,bytes:bytes.length,sha256:crypto.createHash('sha256').update(bytes).digest('hex')});
      fs.chmodSync(file,0o644); fs.utimesSync(file,new Date('2000-01-01T00:00:00Z'),new Date('2000-01-01T00:00:00Z'));
    } else throw Error('Unexpected browser package entry');
  }
}
inventory(extension.path);
entries.sort((a,b)=>a.path < b.path ? -1 : a.path > b.path ? 1 : 0);
const contentDigest = crypto.createHash('sha256').update(JSON.stringify(entries)).digest('hex');
execFileSync('/usr/bin/zip',['-X','-q',archive,...entries.map(entry=>entry.path)],
  {cwd:extension.path,env:{...process.env,TZ:'UTC',LC_ALL:'C'}});
const images = path.join(output,'listing'); fs.mkdirSync(images);
fs.copyFileSync(path.join(repo,'assets/icons/icon-128x128.png'),path.join(images,'store-icon-128.png'));
const catalog = JSON.parse(fs.readFileSync(path.join(repo,'packages/store-screenshots/images/catalog.json')));
const mac = catalog.targets.find(row=>row.id==='mac-en-us');
const selected = ['01-multiple-chats.png','02-desktop-controls.png','04-computers.png','05-files.png','09-wide-chat.png'];
const sources = [];
for (const name of selected) {
  const row = mac.images.find(row=>row.file==='apple/mac/'+name);
  if (!row) throw Error('Canonical desktop screenshot missing: '+name);
  const sourceFile = row.storeFile || row.file;
  const source = path.join(repo,'packages/store-screenshots/images',sourceFile), target = path.join(images,name);
  execFileSync('/usr/bin/sips',['-z','800','1280',source,'--out',target],{stdio:'pipe'});
  sources.push({file:name,source:sourceFile,sourceSha256:crypto.createHash('sha256').update(fs.readFileSync(source)).digest('hex'),caption:row.caption});
}
fs.writeFileSync(path.join(output,'listing-assets.json'),JSON.stringify(sources,null,2)+'\n');
fs.writeFileSync(path.join(output,'submission-notes.txt'),
  'Aglit AI '+extension.version+'\n\nCombined browser control, website userscripts, and desktop-stream passkeys. Requires the compatible Aglit desktop runtime and native messaging host. Screenshots show the existing Aglit desktop application.\n\nCandidate only: existing Web Store item identity, privacy declarations, permission justifications and current listing must be reconciled before upload. Browser content selected during tasks may be processed by the configured runtime and AI providers. Browser automation uses the MIT-licensed iFurySt/open-browser-use source pinned in open-browser-use-receipt.json; the redistribution license is included in the archive.\n');
const hashFile = file => crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex');
const candidate = {version:extension.version,extensionId:identity.extensionId,publisherId:identity.publisherId,
  archive,archiveSha256:hashFile(archive),contentDigest,files:entries,listing:images,
  images:sources.map(source=>({...source,sha256:hashFile(path.join(images,source.file))})),
  icon:{file:'store-icon-128.png',sha256:hashFile(path.join(images,'store-icon-128.png'))}};
fs.writeFileSync(path.join(output,'candidate.json'),JSON.stringify(candidate,null,2)+'\n',{flag:'wx',mode:0o600});
console.log(JSON.stringify({archive,listing:images,version:extension.version,screenshots:sources.length,contentDigest}));
