'use strict';
const {test}=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path'),Module=require('node:module');
const head='a'.repeat(40),previous='b'.repeat(40);
function fixture(encoding='base64'){
 const reads=[],writes=[],file=path.join(__dirname,'pipeline-source-observer.cjs'),m=new Module(file,module);m.filename=file;m.paths=Module._nodeModulePaths(__dirname);const original=m.require.bind(m);
 m.require=name=>name==='node:child_process'?{execFileSync(exe,args){assert.equal(exe,'fixture-gh');const url=args[1];reads.push(url);if(url.includes('/commits?'))return JSON.stringify([head,previous].map(sha=>({sha,commit:{message:'verified commit',committer:{date:new Date().toISOString()}},html_url:'https://example.invalid/'+sha})));
 const match=url.match(/contents\/(.+)\?ref=([a-f0-9]{40})$/);assert.ok(match);let source='';
 if(match[2]===head)source='authorization?.pairedMobileRelease authorization?.submitForReview ensureManualAppStoreRelease App Store target is not authorized for this Pipeline release Paired Android targets are not authorized authorization?.compileOnly Compilation-only Pipeline authorization required Compilation-only Pipeline jobs cannot sign or upload';
 else if(match[1]==='scripts/deploy/pipeline-resource-release.cjs')source='authorization?.submitForReview';
 else if(match[1]==='packages/mobile-app/scripts/deploy-ios.js')source='ensureManualAppStoreRelease authorization?.submitForReview';
 return JSON.stringify({encoding,content:Buffer.from(source).toString('base64')});
 }}:original(name);m._compile(fs.readFileSync(file,'utf8'),file);
 const api=async body=>{writes.push(structuredClone(body));return body.action==='cd-cursor'?{version:1,headSha:head}:{pairedMobileReleaseSupported:true,iosReviewSubmissionSupported:true,iosCompileOnlySupported:true};};
 return{reads,writes,observe:sha=>m.exports.createSourceObserver({config:{repo:__dirname,githubExecutable:'fixture-gh'},buildPlatform:'mac',api,...(sha?{mobileSourceSha:sha}:{})})()};
}
test('exact prior mobile source is verified independently while canonical master identity remains current',async()=>{
 const f=fixture();await f.observe(previous);const published=f.writes.filter(v=>v.action==='source').at(-1).source;
 assert.equal(published.headSha,head);assert.equal(published.commits[0].pairedMobileRelease,undefined);assert.equal(published.commits[1].iosReviewSubmission,true);assert.equal(published.commits[1].pairedMobileRelease,false);
 assert.ok(f.reads.filter(v=>v.includes('/contents/')).every(v=>v.endsWith('?ref='+previous)));
 const current=fixture();await current.observe();assert.equal(current.writes.filter(v=>v.action==='source').at(-1).source.commits[0].pairedMobileRelease,true);
});
test('unobserved master revision and unverified content never grant source capability',async()=>{
 const f=fixture();await assert.rejects(()=>f.observe('c'.repeat(40)));assert.equal(f.writes.length,0);
 const invalid=fixture('utf8');await invalid.observe(previous);assert.equal(invalid.writes.filter(v=>v.action==='source').at(-1).source.commits[1].iosReviewSubmission,false);
});
