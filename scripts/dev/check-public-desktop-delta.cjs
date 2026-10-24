#!/usr/bin/env node
'use strict';
// Actual source + pinned differential engine, synthetic ZIP/blockmaps and local HTTP ranges.
// No released assets, profile, credentials, app, VM or network service is modified.
const fs=require('node:fs'),path=require('node:path'),os=require('node:os'),crypto=require('node:crypto');
const http=require('node:http'),zlib=require('node:zlib'),assert=require('node:assert/strict');
const {Readable,Transform}=require('node:stream'),{pipeline}=require('node:stream/promises');
const {execFileSync}=require('node:child_process'),{createRequire}=require('node:module');
async function main(){
  assert.equal(process.platform,'darwin');assert.equal(process.arch,'arm64');
  assert.equal(process.argv.length,4);assert.equal(process.argv[2],'--dependencies');
  const dependencies=path.resolve(process.argv[3]),requireDependency=createRequire(path.join(dependencies,'fixture.cjs'));
  assert.equal(requireDependency('electron-updater/package.json').version,'6.8.9');
  assert.equal(requireDependency('builder-util-runtime/package.json').version,'9.7.0');
  const root=path.resolve(__dirname,'../..'),fixture=fs.mkdtempSync(path.join(fs.realpathSync(os.tmpdir()),'aglit-public-delta-'));
  fs.chmodSync(fixture,0o700);
  const compiled=path.join(fixture,'delta.cjs');
  await requireDependency('esbuild').build({stdin:{contents:"export * from './packages/desktop-app/api/src/services/core/public-desktop-delta'; export * from './packages/desktop-app/api/src/services/core/node-http-executor'; export * from './packages/desktop-app/api/src/services/core/public-desktop-transfer';",resolveDir:root,loader:'ts'},bundle:true,platform:'node',format:'cjs',outfile:compiled,nodePaths:[dependencies],logLevel:'silent'});
  const {tryPublicDesktopZipDelta,reusePublicDesktopZipBaseline,NodeHttpExecutor,publicDesktopTransfer}=require(compiled);
  // Execute the exact shipping method with only platform/profile/UI/storage dependencies injected.
  const serviceSource=fs.readFileSync(path.join(root,'packages/desktop-app/api/src/services/core/auto-updater-service.ts'),'utf8');
  const method=serviceSource.slice(serviceSource.indexOf('  private async downloadPublicUpdate()'),serviceSource.indexOf('  private async activatePublicUpdate()')).replace('private async','async');
  const harness=await requireDependency('esbuild').transform('export function updaterHarness(deps:any){const {PathManager,crypto,fs,path,tryPublicDesktopZipDelta,reusePublicDesktopZipBaseline,publicDesktopTransfer,assertDesktopDownloadCapacity,desktopReleaseRepository,Readable,Transform,pipeline}=deps;return class {'+method+'}}',{loader:'ts',format:'cjs'});
  const harnessModule={exports:{}};new Function('module','exports',harness.code)(harnessModule,harnessModule.exports);

  const profile=path.join(fixture,'profile'),cache=path.join(profile,'deploy/managed-updates');fs.mkdirSync(cache,{recursive:true,mode:0o700});
  const body=crypto.randomBytes(2*1024*1024);fs.writeFileSync(path.join(fixture,'body'),body);
  execFileSync('/usr/bin/python3',['-c',"import pathlib,sys,zipfile\np=pathlib.Path(sys.argv[1]);a=(p/'body').read_bytes();b=bytearray(a);b[700000:701024]=b'Z'*1024\nfor name,data in [('old.zip',a),('new.zip',b)]:\n with zipfile.ZipFile(p/name,'w',compression=zipfile.ZIP_STORED) as z:\n  info=zipfile.ZipInfo('Aglit AI.app/Contents/Resources/fixture.bin',date_time=(2026,1,1,0,0,0));z.writestr(info,data)",fixture]);
  const oldZip=fs.readFileSync(path.join(fixture,'old.zip')),newZip=fs.readFileSync(path.join(fixture,'new.zip'));
  const digest=(bytes,algorithm,encoding)=>crypto.createHash(algorithm).update(bytes).digest(encoding);
  const map=bytes=>{const sizes=[],checksums=[];for(let i=0;i<bytes.length;i+=65536){const block=bytes.subarray(i,i+65536);sizes.push(block.length);checksums.push(crypto.createHash('sha256').update(block).digest().subarray(0,18).toString('base64'));}return zlib.gzipSync(JSON.stringify({version:'2',files:[{name:'file',offset:0,sizes,checksums}]}));};
  const oldMap=map(oldZip),newMap=map(newZip),repository='https://github.com/Aglit-AI/desktop-app-release-canary';
  const receipt=(version,zip,blockmap)=>({kind:'aglit-github-release-v1',package:'desktop-app',platform:'mac',version,sourceCommit:'a'.repeat(40),assets:[['dmg',Buffer.from('not-an-installer-fixture')],['zip',zip],['zip.blockmap',blockmap]].map(([ext,bytes])=>({name:'Aglit.AI-'+version+'-mac-arm64.'+ext,size:bytes.length,sha256:digest(bytes,'sha256','hex'),sha512:digest(bytes,'sha512','base64')}))});
  const oldReceipt=receipt('99.0.1',oldZip,oldMap),nextReceipt=receipt('99.0.2',newZip,newMap);
  const oldFile=path.join(cache,oldReceipt.assets[1].name);fs.writeFileSync(oldFile,oldZip,{mode:0o600});
  const baseline={archivePath:oldFile,receipt:oldReceipt},requests=[];
  let corruptMap=false,corruptRanges=false;
  const server=http.createServer((request,response)=>{
    requests.push({path:request.url,range:request.headers.range||null,authorization:Boolean(request.headers.authorization),cookie:Boolean(request.headers.cookie)});
    let bytes=request.url.endsWith(oldReceipt.assets[2].name)?oldMap:request.url.endsWith(nextReceipt.assets[2].name)?newMap:newZip;
    if(corruptMap&&request.url.endsWith(nextReceipt.assets[2].name)){bytes=Buffer.from(bytes);bytes[0]^=1;}
    const range=/^bytes=(\d+)-(\d+)$/.exec(request.headers.range||'');
    if(range){const start=Number(range[1]),end=Number(range[2]);bytes=Buffer.from(bytes.subarray(start,end+1));if(corruptRanges&&bytes.length)bytes[0]^=1;response.writeHead(206,{'Content-Length':bytes.length,'Content-Range':`bytes ${start}-${end}/${newZip.length}`,'Accept-Ranges':'bytes'});}
    else response.writeHead(200,{'Content-Length':bytes.length,'Content-Type':'application/octet-stream'});
    response.end(bytes);
  });
  await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));const port=server.address().port;
  const originalFetch=global.fetch;
  global.fetch=(url,options)=>{const source=new URL(url);assert.equal(source.origin,'https://github.com');assert.ok(source.pathname.startsWith('/Aglit-AI/desktop-app-release-canary/releases/download/'));return originalFetch('http://127.0.0.1:'+port+source.pathname,options);};
  class FixtureExecutor extends NodeHttpExecutor{createRequest(options,callback){assert.equal(options.hostname,'github.com');return http.request({...options,protocol:'http:',hostname:'127.0.0.1',port,agent:false},callback);}}
  const executor=new FixtureExecutor(),destination=name=>{const directory=path.join(cache,name);fs.mkdirSync(directory,{mode:0o700});return path.join(directory,nextReceipt.assets[1].name);};
  const results={kind:'aglit-public-desktop-delta-local-validation-v1',fixture,engine:'electron-updater@6.8.9',source:execFileSync('git',['rev-parse','HEAD'],{cwd:root,encoding:'utf8'}).trim(),cases:[]};
  try{
    const progress=[]; const transfer=publicDesktopTransfer(profile,nextReceipt.version,newZip.length,p=>progress.push(p));
    const output=destination('success');assert.equal(await tryPublicDesktopZipDelta({baseline,receipt:nextReceipt,repository,profileRoot:profile,destination:output,executor,onProgress:transfer.deltaProgress,onPayloadBytes:transfer.deltaPayload}),true);assert.deepEqual(fs.readFileSync(output),newZip);
    const ranges=requests.filter(r=>r.range).map(r=>/^bytes=(\d+)-(\d+)$/.exec(r.range));const transferred=ranges.reduce((n,r)=>n+Number(r[2])-Number(r[1])+1,0);assert.ok(transferred>0&&transferred<newZip.length);
    transfer.finish('delta',true); const journal=()=>fs.readFileSync(path.join(profile,'public-desktop-transfer.jsonl'),'utf8').trim().split('\n').map(JSON.parse);
    assert.equal(journal()[0].deltaPayloadBytes,transferred);assert.equal(journal()[0].fullZipBytes,newZip.length);assert.equal(journal()[0].method,'delta');assert.equal(progress.at(-1).transferred,transferred);assert.equal(progress.at(-1).total,transferred);assert.equal(progress.at(-1).percent,100);
    assert.ok(progress.every(p=>Object.values(p).every(Number.isFinite)));
    results.cases.push({case:'actual-differential-progress-and-durable-byte-proof',passed:true,notifications:progress.length});
    results.cases.push({case:'actual-http-range-ZIP-reconstruction',passed:true,downloadedRangeBytes:transferred,fullZipBytes:newZip.length});
    assert.equal(await reusePublicDesktopZipBaseline({baseline,receipt:oldReceipt,profileRoot:profile}),oldFile);results.cases.push({case:'same-receipt-verified-baseline-reuse',passed:true});
    const count=requests.length,missing=destination('missing');assert.equal(await tryPublicDesktopZipDelta({baseline:null,receipt:nextReceipt,repository,profileRoot:profile,destination:missing,executor}),false);assert.equal(requests.length,count);assert.equal(fs.existsSync(missing),false);results.cases.push({case:'missing-baseline-selects-full-download',passed:true});
    corruptMap=true;const mapOutput=destination('bad-map');assert.equal(await tryPublicDesktopZipDelta({baseline,receipt:nextReceipt,repository,profileRoot:profile,destination:mapOutput,executor}),false);assert.equal(fs.existsSync(mapOutput),false);corruptMap=false;results.cases.push({case:'changed-blockmap-rejected-before-output',passed:true});
    const fallback=publicDesktopTransfer(profile,nextReceipt.version,newZip.length,()=>{});
    corruptRanges=true;const corruptOutput=destination('bad-range');assert.equal(await tryPublicDesktopZipDelta({baseline,receipt:nextReceipt,repository,profileRoot:profile,destination:corruptOutput,executor,onProgress:fallback.deltaProgress,onPayloadBytes:fallback.deltaPayload}),false);assert.equal(fs.existsSync(corruptOutput),false);corruptRanges=false;const fullResponse=await originalFetch('http://127.0.0.1:'+port+'/full.zip');let fullReceived=0;for await(const chunk of fullResponse.body){fullReceived+=chunk.length;fallback.fullPayload(chunk.length);fallback.fullProgress({transferred:fullReceived,total:newZip.length,percent:fullReceived/newZip.length*100,bytesPerSecond:1});}assert.equal(fullReceived,newZip.length);fallback.finish('full',true);assert.equal(journal().at(-1).method,'full-fallback');assert.equal(journal().at(-1).deltaPayloadBytes,transferred);assert.equal(journal().at(-1).fullPayloadBytes,newZip.length);results.cases.push({case:'corrupt-reconstruction-rejected-and-owned-partial-removed',passed:true});
    const Updater=harnessModule.exports.updaterHarness({PathManager:{getUserDataPath:()=>profile},crypto,fs,path,tryPublicDesktopZipDelta,reusePublicDesktopZipBaseline,publicDesktopTransfer,assertDesktopDownloadCapacity:()=>{},desktopReleaseRepository:()=>repository,Readable,Transform,pipeline});
    let stored=baseline;const ui=[],errors=[];const updater=new Updater();Object.assign(updater,{nodeHttpExecutor:executor,storageManager:{get:async()=>stored,put:async(_space,_key,value)=>{stored=value;}},fetchPublicRelease:async()=>({metadata:{},receipt:nextReceipt}),compareVersions:(a,b)=>a===b?0:1,isNewerThanCurrentVersion:()=>true,pickManagedZipAsset:()=>({...nextReceipt.assets[1],url:repository+'/releases/download/v'+nextReceipt.version+'/'+nextReceipt.assets[1].name}),resolveReleaseAssetUrl:value=>value,shouldAllowAutoDownload:()=>true,emit:(event,value)=>ui.push({event,value}),sendToRenderer:()=>{},emitUpdateError:error=>errors.push(error),automaticInstallEnabled:()=>false});
    await updater.downloadPublicUpdate();assert.equal(errors.length,0);assert.equal(updater.updateDownloaded,true);assert.equal(updater.isDownloadingUpdate,false);assert.equal(journal().at(-1).method,'delta');assert.equal(journal().at(-1).deltaPayloadBytes,transferred);assert.ok(ui.some(row=>row.event==='download-progress'&&row.value.percent===100));assert.deepEqual(fs.readFileSync(stored.archivePath),newZip);
    await updater.downloadPublicUpdate();assert.equal(journal().at(-1).method,'delta'); // current pending receipt avoids another attempt
    updater.managedPublicUpdate=null;await updater.downloadPublicUpdate();assert.equal(journal().at(-1).method,'reuse');assert.equal(journal().at(-1).fullPayloadBytes,0);
    stored=baseline;updater.managedPublicUpdate=null;corruptRanges=true;await updater.downloadPublicUpdate();corruptRanges=false;assert.equal(errors.length,0);assert.equal(journal().at(-1).method,'full-fallback');assert.equal(journal().at(-1).deltaPayloadBytes,transferred);assert.equal(journal().at(-1).fullPayloadBytes,newZip.length);assert.equal(journal().at(-1).verified,true);assert.deepEqual(fs.readFileSync(stored.archivePath),newZip);
    stored=baseline;updater.managedPublicUpdate=null;corruptMap=true;await updater.downloadPublicUpdate();corruptMap=false;assert.equal(errors.length,0);assert.equal(journal().at(-1).method,'full-fallback');assert.equal(journal().at(-1).deltaPayloadBytes,0);assert.equal(journal().at(-1).fullPayloadBytes,newZip.length);assert.equal(journal().at(-1).verified,true);
    results.cases.push({case:'shipping-updater-method-delta-reuse-corrupt-delta-full-fallback',passed:true});
    results.cases.push({case:'shipping-updater-corrupt-blockmap-before-body-records-zero-byte-fallback',passed:true});
    const reused=publicDesktopTransfer(profile,oldReceipt.version,oldZip.length,()=>{});reused.finish('reuse',true);assert.equal(journal().at(-1).method,'reuse');assert.equal(journal().at(-1).deltaPayloadBytes,0);assert.equal(journal().at(-1).fullPayloadBytes,0);
    const bounded=[];const recorder=publicDesktopTransfer(profile,nextReceipt.version,newZip.length,p=>bounded.push(p));for(let i=0;i<1000;i++)recorder.deltaProgress({transferred:i,total:1000,percent:i/10,bytesPerSecond:1});assert.equal(bounded.length,1);recorder.deltaProgress({transferred:1000,total:1000,percent:100,bytesPerSecond:1});assert.equal(bounded.length,2);for(let i=0;i<1000;i++)recorder.deltaProgress({transferred:1000,total:1000,percent:100,bytesPerSecond:1});assert.equal(bounded.length,2);
    const diagnostic=path.join(profile,'public-desktop-transfer.jsonl');assert.equal(fs.statSync(diagnostic).mode&0o777,0o600);fs.writeFileSync(diagnostic,'x'.repeat(65536));recorder.finish('delta',false);assert.ok(fs.statSync(diagnostic).size<1024);assert.equal(journal().at(-1).verified,false);
    const sentinel=path.join(fixture,'sentinel');fs.writeFileSync(sentinel,'keep');fs.unlinkSync(diagnostic);fs.symlinkSync(sentinel,diagnostic);recorder.finish('delta',true);assert.equal(fs.readFileSync(sentinel,'utf8'),'keep');fs.unlinkSync(diagnostic);
    results.cases.push({case:'actual-full-HTTP-fallback-separate-payload-counts',passed:true,fullPayloadBytes:fullReceived});results.cases.push({case:'bounded-private-journal-rate-limit-reuse-and-symlink-refusal',passed:true});
    assert.ok(requests.every(r=>!r.authorization&&!r.cookie));results.noCredentialHeaders=true;
    fs.writeFileSync(path.join(fixture,'result.json'),JSON.stringify(results,null,2)+'\n',{mode:0o600});console.log(JSON.stringify(results,null,2));
  }finally{global.fetch=originalFetch;await new Promise(resolve=>server.close(resolve));}
}
main().catch(error=>{console.error(error);process.exitCode=1;});
