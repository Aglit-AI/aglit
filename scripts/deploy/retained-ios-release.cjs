'use strict';
// Explicit operator CLI fallback for an already compiled unsigned iOS artifact.
// This never manufactures a Pipeline lease or creates another cloud build.
const fs=require('node:fs'),path=require('node:path');
const {execFileSync,spawnSync}=require('node:child_process');
const {parseEnv}=require('node:util');
const {inspectUnsignedArchive,fileHash}=require('./pipeline-unsigned-archive.cjs');
const root=path.resolve(__dirname,'../..');
function readJson(file,limit=16000){const s=fs.lstatSync(file);if(!s.isFile()||s.isSymbolicLink()||fs.realpathSync(file)!==file||s.size>limit)throw Error('Unsafe retained release record');return JSON.parse(fs.readFileSync(file,'utf8'));}
function option(args,key){const i=args.indexOf(key);return i<0?null:args[i+1];}
function save(file,value){fs.writeFileSync(file,JSON.stringify(value)+'\n',{flag:'wx',mode:0o600});}
function authorizeRetainedIosRelease(args=process.argv.slice(2)){
 if(process.env.AGLIT_PIPELINE_RESOURCE_JOB_ID||process.env.AGLIT_PIPELINE_RELEASE_AUTHORIZATION)throw Error('CLI fallback cannot impersonate Pipeline authorization');
 const file=process.env.AGLIT_IOS_RETAINED_RELEASE_RECEIPT,s=fs.lstatSync(file);
 if((s.mode&0o077)!==0||s.uid!==process.getuid())throw Error('Retained CLI receipt must belong to the local operator');
 const r=readJson(file);
 if(Object.keys(r).sort().join(',')!=='archiveSha256,build,cloudBuildId,createdAt,expiresAt,internalGroupIds,kind,nativeSource,originalJobId,output,toolingSource,version'||r.kind!=='retained-ios-cli-v1'||! /^[a-f0-9]{40}$/.test(r.toolingSource)||! /^[a-f0-9]{40}$/.test(r.nativeSource)||! /^[a-f0-9]{64}$/.test(r.archiveSha256)||! /^[a-f0-9-]{36}$/.test(r.originalJobId)||! /^[a-f0-9-]{36}$/.test(r.cloudBuildId)||!Array.isArray(r.internalGroupIds)||!r.internalGroupIds.length||r.internalGroupIds.some(id=>typeof id!=='string'||! /^[a-f0-9-]{36}$/.test(id))||!Number.isSafeInteger(r.createdAt)||!Number.isSafeInteger(r.expiresAt)||r.createdAt>Date.now()||r.expiresAt<Date.now()||r.expiresAt-r.createdAt>7200000||!path.isAbsolute(r.output)||path.join(r.output,'retained-release.json')!==file)throw Error('Invalid or expired retained CLI release scope');
 if(execFileSync('git',['rev-parse','HEAD'],{cwd:root,encoding:'utf8'}).trim()!==r.toolingSource)throw Error('Retained CLI tooling changed');
 const app=readJson(path.join(root,'packages/mobile-app/app.json'));
 if(app.expo?.ios?.bundleIdentifier!=='ai.aglit.mobile'||app.expo.version!==r.version||String(app.expo.ios.buildNumber)!==r.build)throw Error('Retained CLI native metadata changed');
 const output=path.join(r.output,'ios');
 if(option(args,'--output-dir')!==output||!args.includes('--skip-git')||args.some(a=>['--submit-for-review','--submit-only','--agentic-submit','--clear-superseded-releases','--submit-beta-review'].includes(a)))throw Error('CLI operation exceeds retained release scope');
 if(args.includes('--build-only')){
  if(!args.includes('--skip-version-bump')||option(args,'--import-unsigned-archive')!==path.join(r.output,'cloud/unpacked/AglitAI.xcarchive')||args.includes('--upload-only'))throw Error('Only the retained archive may be signed');
 }else if(!args.includes('--upload-only')||!args.includes('--no-submit-for-review')||!args.includes('--no-submit-beta-review')||!args.includes('--testflight')||option(args,'--testflight-groups')!==r.internalGroupIds.join(','))throw Error('Only existing internal TestFlight distribution is authorized');
 if(fileHash(path.join(r.output,'cloud/native-archive.tar.gz'))!==r.archiveSha256)throw Error('Retained CLI artifact changed');
 return {authorized:true,resume:{source:r.nativeSource},retained:r};
}
function loadOperatorEnvironment(config){
 const env={...process.env};
 if(!path.isAbsolute(config.operatorConfigRoot))throw Error('Operator configuration missing');
 for(const name of ['.env.shared','.env.production','.env.local','packages/mobile-app/.env.local']){const p=path.join(config.operatorConfigRoot,name);if(fs.existsSync(p))Object.assign(env,parseEnv(fs.readFileSync(p,'utf8')));}
 for(const key of ['APP_STORE_CONNECT_KEY_PATH','APP_STORE_CONNECT_PRIVATE_KEY_PATH','APP_STORE_CONNECT_API_KEY_PATH','ASC_KEY_PATH'])if(env[key]&&!path.isAbsolute(env[key]))env[key]=path.resolve(config.operatorConfigRoot,'packages/mobile-app',env[key]);
 env.LANG='en_US.UTF-8';env.LC_ALL='en_US.UTF-8';env.AGLIT_IOS_USE_ASC_XCODEBUILD_AUTH='1';return env;
}
function appleStatus(env,args){
 const r=spawnSync(process.execPath,['packages/mobile-app/scripts/asc-status.js',...args,'--json'],{cwd:root,env,encoding:'utf8',timeout:45000,maxBuffer:256000});
 if(r.status!==0)throw Error('Fresh Apple status unavailable; no upload started');
 return JSON.parse(r.stdout.slice(r.stdout.indexOf('{')));
}
function requireUnusedBuild(env,build){
 const r=appleStatus(env,['--builds','--build',build,'--limit','5']).builds,u=new URL(r.links.self);
 if(u.origin!=='https://api.appstoreconnect.apple.com'||u.pathname!=='/v1/builds'||u.searchParams.get('filter[app]')!=='6754395814'||u.searchParams.get('filter[version]')!==build||!Array.isArray(r.data)||r.data.length||r.meta?.paging?.total!==0)throw Error('Build already uploaded or availability unknown; preserve it');
}
function run(env,args){const r=spawnSync(process.execPath,['packages/mobile-app/scripts/deploy-ios.js',...args],{cwd:root,env,stdio:'inherit'});if(r.status!==0)throw Error('Retained iOS operation stopped; preserve exact output and inspect before retry');}
async function resumeRetainedRelease(configPath,originalJobId,output,mode='release'){
 if(!['release','--inspect-only'].includes(mode))throw Error('Unknown retained release mode');
 if(process.platform!=='darwin'||process.arch!=='arm64'||! /^[a-f0-9-]{36}$/.test(originalJobId)||!path.isAbsolute(output)||fs.existsSync(output)||process.env.AGLIT_PIPELINE_RESOURCE_JOB_ID||process.env.AGLIT_PIPELINE_RELEASE_AUTHORIZATION)throw Error('A fresh local retained release and native Mac are required');
 const config=readJson(configPath),source=execFileSync('git',['rev-parse','HEAD'],{cwd:root,encoding:'utf8'}).trim();
 const record=readJson(path.join(config.artifactDirectory,'jobs',originalJobId,'outputs/cloud/build.json'));
 execFileSync('git',['merge-base','--is-ancestor',record.source,source],{cwd:root});
 execFileSync('git',['diff','--quiet',record.source,source,'--','packages/mobile-app',':(exclude)packages/mobile-app/scripts/deploy-ios.js'],{cwd:root});
 const admitted=inspectUnsignedArchive(config,{targetJobId:originalJobId,source:record.source,version:record.version,build:String(record.build)});
 const env=loadOperatorEnvironment(config);requireUnusedBuild(env,String(record.build));
 const groups=appleStatus(env,['--beta-groups']).betaGroups,u=new URL(groups.links.self);
 if(u.origin!=='https://api.appstoreconnect.apple.com'||u.pathname!=='/v1/apps/6754395814/betaGroups'||groups.links.next||!Array.isArray(groups.data))throw Error('Unbound internal TestFlight groups');
 const internalGroupIds=groups.data.filter(g=>g.attributes?.isInternalGroup===true).map(g=>g.id);
 if(!internalGroupIds.length||internalGroupIds.some(id=>! /^[a-f0-9-]{36}$/.test(id)))throw Error('Existing internal TestFlight group required');
 const {resolveReleaseOutput}=require('../../packages/mobile-app/scripts/release-output.cjs');
 if(resolveReleaseOutput({args:['--output-dir',path.join(output,'ios')],repoRoot:root,version:record.version,build:String(record.build)})!==path.join(output,'ios'))throw Error('Noncanonical retained output');
 if(mode==='--inspect-only'){console.log(JSON.stringify({toolingSource:source,nativeSource:record.source,version:record.version,build:String(record.build),archiveSha256:admitted.archiveSha256,cloudBuildId:admitted.cloudBuildId,internalGroupIds,appleBuild:'absent',mode:'read-only'}));return;}
 fs.mkdirSync(path.dirname(output),{recursive:true,mode:0o700});fs.mkdirSync(output,{mode:0o700});const cloud=path.join(output,'cloud');fs.mkdirSync(cloud,{mode:0o700});
 const copy=path.join(cloud,'native-archive.tar.gz');fs.copyFileSync(admitted.archiveFile,copy,fs.constants.COPYFILE_EXCL);
 if(fileHash(copy)!==admitted.archiveSha256)throw Error('Retained archive copy mismatch');
 const unpack=path.join(cloud,'unpacked');fs.mkdirSync(unpack,{mode:0o700});
 const extract=`import tarfile,posixpath,sys\nfrom pathlib import PurePosixPath\nwith tarfile.open(sys.argv[1]) as t:\n for m in t.getmembers():\n  p=PurePosixPath(m.name)\n  if p.is_absolute() or '..' in p.parts or not p.parts or p.parts[0] not in ('AglitAI.xcarchive','provenance.json') or m.islnk() or not (m.isfile() or m.isdir() or m.issym()): raise ValueError('Unsafe unsigned archive member')\n  if m.issym():\n   target=posixpath.normpath(posixpath.join(posixpath.dirname(m.name),m.linkname))\n   if m.linkname.startswith('/') or not target.startswith('AglitAI.xcarchive/'): raise ValueError('Unsafe archive link')\n t.extractall(sys.argv[2],filter='data')\n`;
 execFileSync('python3',['-c',extract,copy,unpack],{timeout:120000,stdio:'ignore'});
 const proof=readJson(path.join(unpack,'provenance.json'),2000000);
 if(JSON.stringify(proof)!==JSON.stringify(admitted.proof))throw Error('Retained archive extraction proof changed');
 const now=Date.now(),receipt={kind:'retained-ios-cli-v1',toolingSource:source,nativeSource:record.source,originalJobId,archiveSha256:admitted.archiveSha256,cloudBuildId:admitted.cloudBuildId,version:record.version,build:String(record.build),internalGroupIds,output,createdAt:now,expiresAt:now+7200000};
 const receiptFile=path.join(output,'retained-release.json');save(receiptFile,receipt);env.AGLIT_IOS_RETAINED_RELEASE_RECEIPT=receiptFile;
 save(path.join(output,'signing-started.json'),{startedAt:Date.now(),nativeSource:record.source,archiveSha256:admitted.archiveSha256});
 run(env,['--build-only','--skip-version-bump','--skip-git','--import-unsigned-archive',path.join(unpack,'AglitAI.xcarchive'),'--output-dir',path.join(output,'ios')]);
 const ipa=path.join(output,'ios/AglitAI.ipa'),ipaSha256=fileHash(ipa);requireUnusedBuild(env,receipt.build);
 if(fileHash(admitted.archiveFile)!==admitted.archiveSha256||fileHash(copy)!==admitted.archiveSha256)throw Error('Original retained archive changed');
 save(path.join(output,'upload-started.json'),{startedAt:Date.now(),version:receipt.version,build:receipt.build,ipaSha256});
 run(env,['--upload-only','--skip-git','--no-submit-for-review','--testflight','--testflight-groups',internalGroupIds.join(','),'--no-submit-beta-review','--output-dir',path.join(output,'ios')]);
 if(fileHash(ipa)!==ipaSha256)throw Error('Uploaded IPA changed');
 save(path.join(output,'release-complete.json'),{completedAt:Date.now(),version:receipt.version,build:receipt.build,nativeSource:receipt.nativeSource,toolingSource:source,ipaSha256,internalGroupIds,evidence:'Existing native archive signed locally and uploaded; Apple processing and internal groups checked by release helper; physical acceptance separate'});
 console.log('Retained native archive release completed; no cloud build or public App Store submission created.');
}
module.exports={authorizeRetainedIosRelease,resumeRetainedRelease};
if(require.main===module){const args=process.argv.slice(2);if(args.length<3||args.length>4){console.error('Expected operator config, retained job ID, durable output and optional --inspect-only');process.exitCode=1;}else resumeRetainedRelease(...args).catch(error=>{console.error(error.message);process.exitCode=1;});}
