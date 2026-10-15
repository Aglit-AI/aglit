'use strict';
// CI stores ordinary compiled files in GitHub. No R2 or full installer transfer.
const fs = require('node:fs');
const path = require('node:path');
const { inspectArchive, MANIFEST, sha } = require('../../packages/desktop-app/api/src/services/deploy/runtime-release.cjs');
const { gitFeed, git, parseRuntimePointer } = require('../../packages/desktop-app/api/src/services/deploy/runtime-release-git.cjs');

async function stageRuntimeCandidate({ archive, publicKey, feedUrl, directory, publisher, externalOperator = false, authorize }) {
  if(typeof externalOperator!=='boolean'||externalOperator&&(publisher||typeof authorize!=='function'))throw Error('External publisher requires the live Pipeline authorization guard');
  const runGit = (args, cwd, options) => git(args, cwd, { ...options, publisher });
  const feed = gitFeed(feedUrl), inspected = await inspectArchive(archive, publicKey), m = inspected.envelope.manifest;
  fs.mkdirSync(directory, { recursive: true, mode: 0o700 });
  const staging = fs.mkdtempSync(path.join(directory, '.git-candidate-'));
  try {
    await runGit(['init', '--bare', '.'], staging);
    let parent;
    const remote = (await runGit(['ls-remote', '--heads', feed.repository, 'refs/heads/' + feed.ref], staging)).toString().trim();
    if (remote) {
      parent = remote.split(/\s/)[0];
      if (!/^[a-f0-9]{40}$/.test(parent)) throw Error('Invalid GitHub channel head');
      await runGit(['fetch', '--no-tags', '--depth=1', feed.repository, 'refs/heads/' + feed.ref], staging);
    }
    const stamp = Math.floor(Date.now() / 1000);
    const message = Buffer.from('Runtime ' + m.source);
    const chunks = [Buffer.from('commit refs/heads/staged\ncommitter Aglit Runtime Builder <runtime-builder@aglit.ai> ' + stamp + ' +0000\ndata ' + message.length + '\n'),
      message, Buffer.from('\n' + (parent ? 'from ' + parent + '\n' : '') + 'deleteall\n')];
    for (const file of [{ path: MANIFEST, data: inspected.envelopeBytes }, ...inspected.files]) {
      chunks.push(Buffer.from('M 100644 inline ' + file.path + '\ndata ' + file.data.length + '\n'), file.data, Buffer.from('\n'));
    }
    chunks.push(Buffer.from('\n'));
    // One plumbing process stores all blobs without hooks or checkout filters.
    await runGit(['fast-import', '--quiet'], staging, { input: Buffer.concat(chunks) });
    let commit = (await runGit(['rev-parse', 'refs/heads/staged'], staging)).toString().trim();
    const ref = 'runtime-candidates/' + sha(inspected.envelopeBytes);
    if(externalOperator){
      const tree=(await runGit(['rev-parse','refs/heads/staged^{tree}'],staging)).toString().trim();
      const defaultHead=(await runGit(['ls-remote',feed.repository,'HEAD'],staging)).toString().trim().split(/\s/)[0]||null;
      if(defaultHead!==null&&!/^[a-f0-9]{40}$/.test(defaultHead))throw Error('Invalid compiled repository default head');
      const handoff={version:1,repository:feed.repository,ref,source:m.source,manifestSha256:sha(inspected.envelopeBytes),tree,expectedParent:parent||null,defaultParent:defaultHead,
        archive,archiveSha256:sha(fs.readFileSync(archive)),platform:m.platform,arch:m.arch,baselineFingerprint:m.baselineFingerprint,
        keyId:sha(require('node:crypto').createPublicKey(publicKey).export({type:'spki',format:'der'})),
        files:[{path:MANIFEST,bytes:inspected.envelopeBytes.length,sha256:sha(inspected.envelopeBytes)},...inspected.files.map(f=>({path:f.path,bytes:f.data.length,sha256:sha(f.data)}))]};
      const receipt=path.join(directory,'runtime-external-publication.json');
      fs.writeFileSync(receipt,JSON.stringify(handoff)+'\n',{flag:'wx',mode:0o600});
      console.log(JSON.stringify({runtimePublicationAwaitingOperator:{source:m.source,ref,tree,receipt}}));
      const deadline=Date.now()+15*60*1000;
      let published=false;
      while(Date.now()<deadline){
        await authorize();
        const observed=(await runGit(['ls-remote','--heads',feed.repository,'refs/heads/'+ref],staging)).toString().trim();
        if(observed){
          const head=observed.split(/\s/)[0];
          if(!/^[a-f0-9]{40}$/.test(head))throw Error('External publisher returned an invalid candidate');
          await runGit(['fetch','--no-tags','--depth=2',feed.repository,'refs/heads/'+ref],staging);
          const fetched=(await runGit(['rev-parse','FETCH_HEAD'],staging)).toString().trim();
          const actualTree=(await runGit(['rev-parse','FETCH_HEAD^{tree}'],staging)).toString().trim();
          const parents=(await runGit(['show','-s','--format=%P','FETCH_HEAD'],staging)).toString().trim();
          if(fetched!==head||actualTree!==tree||parent&&parents!==parent)throw Error('External candidate moved or does not match the signed artifact tree');
          const files=[{path:MANIFEST,data:inspected.envelopeBytes},...inspected.files];
          const batch=await runGit(['cat-file','--batch'],staging,{input:files.map(f=>head+':'+f.path).join('\n')+'\n',maxBytes:files.reduce((n,f)=>n+f.data.length+128,0)});
          let offset=0;
          for(const file of files){
            const newline=batch.indexOf(10,offset);
            const header=/^[a-f0-9]{40} blob (\d+)$/.exec(batch.subarray(offset,newline).toString());
            if(newline<offset||newline-offset>120||!header||Number(header[1])!==file.data.length)throw Error('External candidate blob identity mismatch');
            offset=newline+1;
            if(!batch.subarray(offset,offset+file.data.length).equals(file.data))throw Error('External candidate bytes differ from signed artifact');
            offset+=file.data.length;
            if(batch[offset++]!==10)throw Error('External candidate blob framing mismatch');
          }
          if(offset!==batch.length)throw Error('Unexpected external candidate bytes');
          commit=head;published=true;break;
        }
        await new Promise(resolve=>setTimeout(resolve,3000));
      }
      if(!published)throw Error('External publication was not confirmed; candidate was not admitted');
    }else{
      await runGit(['push', feed.repository, commit + ':refs/heads/' + ref], staging);
    }
    const actual = (await runGit(['ls-remote', '--heads', feed.repository, 'refs/heads/' + ref], staging)).toString().trim().split(/\s/)[0];
    if (actual !== commit) throw Error('GitHub candidate readback mismatch');
    return { version: 1, source: m.source, platform: m.platform, arch: m.arch,
      baselineFingerprint: m.baselineFingerprint, sha256: sha(inspected.envelopeBytes),
      url: feed.repository, ref, commit };
  } finally { fs.rmSync(staging, { recursive: true, force: true }); }
}
async function publishRuntimePointer({ pointer, feedUrl, expectedCommit, directory, publisher }) {
  const runGit = (args, cwd, options) => git(args, cwd, { ...options, publisher });
  const feed = gitFeed(feedUrl);
  parseRuntimePointer(pointer, feed.repository);
  if (expectedCommit !== null && !/^[a-f0-9]{40}$/.test(expectedCommit || '')) throw Error('Exact prior channel commit required');
  // A distinct, explicitly authorized release action. Git's atomic ref update
  // rejects concurrent sibling publisher changes; targeted Pipeline rollout never calls it.
  const staging = fs.mkdtempSync(path.join(directory, '.git-promote-'));
  try {
    await runGit(['init', '--bare', '.'], staging);
    await runGit(['fetch', '--no-tags', '--depth=2', feed.repository, 'refs/heads/' + pointer.ref], staging);
    const actual = (await runGit(['rev-parse', 'FETCH_HEAD'], staging)).toString().trim();
    if (actual !== pointer.commit) throw Error('Candidate changed before channel publication');
    const parents = (await runGit(['show', '-s', '--format=%P', pointer.commit], staging)).toString().trim();
    if (parents !== (expectedCommit || '')) throw Error('Candidate must directly follow the approved channel commit');
    const before = (await runGit(['ls-remote', '--heads', feed.repository, 'refs/heads/' + feed.ref], staging)).toString().trim().split(/\s/)[0] || null;
    if (before !== expectedCommit) throw Error('Channel changed before publication');
    // A concurrent sibling update makes this ordinary push fail as non-fast-forward.
    await runGit(['push', feed.repository, pointer.commit + ':refs/heads/' + feed.ref], staging);
    const readback = (await runGit(['ls-remote', '--heads', feed.repository, 'refs/heads/' + feed.ref], staging)).toString().trim().split(/\s/)[0];
    if (readback !== pointer.commit) throw Error('GitHub channel readback mismatch');
    return { source: pointer.source, commit: pointer.commit, published: true };
  } finally { fs.rmSync(staging, { recursive: true, force: true }); }
}
async function readRuntimeCandidate(directory, source, digest, publicKey) {
  const receiptBytes = fs.readFileSync(path.join(directory, 'receipt.json'));
  if (sha(receiptBytes) !== digest) throw Error('Runtime candidate receipt mismatch');
  const receipt = JSON.parse(receiptBytes);
  if (receipt.version !== 3 || receipt.sha !== source || !receipt.payloads ||
      Object.keys(receipt.payloads).some(platform => !['mac', 'win', 'linux'].includes(platform))) throw Error('Invalid runtime candidate');
  const values = await Promise.all(Object.entries(receipt.payloads).map(async ([platform, value]) => {
    if (value.mode !== 'runtime' || value.archive !== platform + '/release.runtime.gz') throw Error('Invalid runtime payload path');
    const archive = path.join(directory, value.archive), inspected = await inspectArchive(archive, publicKey), m = inspected.envelope.manifest;
    parseRuntimePointer(value.pointer, gitFeed(value.pointer.url + '#' + value.pointer.ref).repository);
    if (m.source !== source || sha(inspected.envelopeBytes) !== value.pointer.sha256 || m.baselineFingerprint !== value.pointer.baselineFingerprint ||
        m.platform !== value.pointer.platform || m.arch !== value.pointer.arch) throw Error('Runtime payload does not match receipt');
    return [platform, { pointer: value.pointer }];
  }));
  return Object.fromEntries(values);
}
module.exports = { stageRuntimeCandidate, publishRuntimePointer, readRuntimeCandidate };
