'use strict';
// Resume only signing/export from the exact read-only-inspected local archive.
const fs=require('node:fs'),path=require('node:path'),crypto=require('node:crypto');
const {execFileSync}=require('node:child_process');
const {authorizePipelineRelease}=require('./pipeline-release-authorize.cjs');
const {inspectLocalArchive,archiveDigest}=require('./pipeline-local-archive.cjs');
const root=path.resolve(__dirname,'../..'),output=process.argv[2],jobId=process.env.AGLIT_PIPELINE_RESOURCE_JOB_ID,sha=process.env.AGLIT_DEPLOY_SOURCE_REVISION;
(async()=>{
 if(process.argv.length!==3||!path.isAbsolute(output||'')||!/^[a-f0-9-]{36}$/.test(jobId||'')||!/^[a-f0-9]{40}$/.test(sha||''))throw Error('Invalid local resume arguments');
 const authorization=await authorizePipelineRelease(),resume=authorization?.resume;
 if(resume?.compiler!=='local-xcode'||resume.cloudBuildId!==undefined)throw Error('An admitted local archive is required');
 const app=JSON.parse(fs.readFileSync(path.join(root,'packages/mobile-app/app.json'))).expo;
 if(app.version!==resume.version||String(app.ios.buildNumber)!==resume.build)throw Error('Local resume version changed');
 execFileSync('git',['merge-base','--is-ancestor',resume.source,sha],{cwd:root});
 execFileSync('git',['diff','--quiet',resume.source,sha,'--','packages/mobile-app',':(exclude)packages/mobile-app/scripts/deploy-ios.js'],{cwd:root});
 const owner=resume.archiveOwnerJobId||resume.targetJobId;
 const admitted=inspectLocalArchive(authorization,{...resume,targetJobId:owner,activeJobId:jobId});
 const native=path.join(output,'native'),unpack=path.join(native,'unpacked');fs.mkdirSync(native,{mode:0o700});fs.mkdirSync(unpack,{mode:0o700});
 const save=(name,value)=>fs.writeFileSync(path.join(native,name),JSON.stringify(value)+'\n',{flag:'wx',mode:0o600});
 save('resume-started.json',{jobId,...resume,startedAt:Date.now()});
 fs.cpSync(admitted.archive,path.join(unpack,'AglitAI.xcarchive'),{recursive:true,dereference:false,verbatimSymlinks:true,errorOnExist:true,force:false});
 if(archiveDigest(path.join(unpack,'AglitAI.xcarchive'))!==resume.archiveSha256||archiveDigest(admitted.archive)!==resume.archiveSha256)throw Error('Local archive changed during transfer');
 const proof=fs.readFileSync(path.join(path.dirname(admitted.archive),'provenance.json'));
 fs.writeFileSync(path.join(unpack,'provenance.json'),proof,{flag:'wx',mode:0o600});
 save('compile-completed.json',{source:resume.source,runId:jobId,resumedFromRunId:owner,version:resume.version,build:resume.build,compiler:'local-xcode',archiveSha256:resume.archiveSha256,proofSha256:crypto.createHash('sha256').update(proof).digest('hex'),purpose:'release',reused:true,resumedAt:Date.now()});
 await authorizePipelineRelease();
 execFileSync(process.execPath,['packages/mobile-app/scripts/deploy-ios.js','--build-only','--skip-version-bump','--skip-git','--import-unsigned-archive',path.join(unpack,'AglitAI.xcarchive'),'--output-dir',path.join(output,'ios')],{cwd:root,env:{...process.env,AGLIT_IOS_USE_ASC_XCODEBUILD_AUTH:'1'},stdio:'inherit'});
})().catch(error=>{console.error(error.message);process.exitCode=1;});
