'use strict';
// Read-only reconciliation of an explicitly authorized, completed retained release.
const fs=require('node:fs'),path=require('node:path'),os=require('node:os'),crypto=require('node:crypto');
const {execFileSync}=require('node:child_process'),{parseEnv}=require('node:util');
const {inspectUnsignedArchive,fileHash}=require('./pipeline-unsigned-archive.cjs');
const uuid=/^[a-f0-9-]{36}$/,sha=/^[a-f0-9]{40}$/,digest=/^[a-f0-9]{64}$/;
function record(file){
 const st=fs.lstatSync(file);
 if(!st.isFile()||st.isSymbolicLink()||st.uid!==process.getuid()||st.mode&0o077||st.size>16000||fs.realpathSync(file)!==file)throw Error('Unsafe release receipt');
 const fd=fs.openSync(file,fs.constants.O_RDONLY|fs.constants.O_NOFOLLOW);
 try{const opened=fs.fstatSync(fd);if(opened.ino!==st.ino||opened.dev!==st.dev)throw Error('Release receipt changed');const bytes=fs.readFileSync(fd),after=fs.fstatSync(fd);if(after.size!==st.size||after.mtimeMs!==st.mtimeMs)throw Error('Release receipt changed');return JSON.parse(bytes.toString('utf8'));}finally{fs.closeSync(fd);}
}
function directory(file){const st=fs.lstatSync(file);return st.isDirectory()&&!st.isSymbolicLink()&&st.uid===process.getuid()&&fs.realpathSync(file)===file;}
async function inspect(config,job,version,build){
 if(job.action!=='reconcile'||job.reconciliationTargetAction!=='resource-release'||job.resourceId!=='testflight'||!uuid.test(job.targetJobId)||!sha.test(job.sha)||!/^\d+\.\d+\.\d+$/.test(version)||!/^\d+$/.test(build))throw Error('Invalid external release binding');
 const owner=job.resourceResume?.archiveOwnerJobId||job.resourceResume?.targetJobId||job.targetJobId;
 const nativeSource=job.resourceResume?.source||job.sha;
 if(!uuid.test(owner)||!sha.test(nativeSource))throw Error('Invalid native owner');
 const root=path.join(os.homedir(),'.aglit-ai/pipelines/release-artifacts/ios',version+'-'+build);
 if(!fs.existsSync(root))return null;
 if(!directory(root))throw Error('Unsafe retained release root');
 const entries=fs.readdirSync(root);if(entries.length>16)throw Error('Ambiguous retained release inventory');
 const candidates=[];
 for(const name of entries){
  const output=path.join(root,name);if(!directory(output))continue;
  if(!fs.existsSync(path.join(output,'retained-release.json'))||!fs.existsSync(path.join(output,'release-complete.json')))continue;
  const scope=record(path.join(output,'retained-release.json')),complete=record(path.join(output,'release-complete.json'));
  if(scope.kind!=='retained-ios-cli-v1'||scope.originalJobId!==owner||scope.nativeSource!==nativeSource||scope.version!==version||String(scope.build)!==build||scope.output!==output)continue;
  if(!sha.test(scope.toolingSource)||!digest.test(scope.archiveSha256)||!uuid.test(scope.cloudBuildId)||!Array.isArray(scope.internalGroupIds)||!scope.internalGroupIds.length||scope.internalGroupIds.some(id=>!uuid.test(id))||!Number.isSafeInteger(scope.createdAt)||!Number.isSafeInteger(scope.expiresAt)||scope.expiresAt-scope.createdAt>7200000||scope.createdAt>complete.completedAt||scope.expiresAt<complete.completedAt||!Number.isSafeInteger(complete.completedAt)||complete.completedAt>Date.now()||complete.version!==version||String(complete.build)!==build||complete.nativeSource!==nativeSource||complete.toolingSource!==scope.toolingSource||!digest.test(complete.ipaSha256)||JSON.stringify(complete.internalGroupIds)!==JSON.stringify(scope.internalGroupIds))throw Error('Completed retained release scope changed');
  execFileSync('git',['merge-base','--is-ancestor',nativeSource,job.sha],{cwd:config.repo,timeout:10000});
  execFileSync('git',['diff','--quiet',nativeSource,job.sha,'--','packages/mobile-app',':(exclude)packages/mobile-app/scripts/deploy-ios.js'],{cwd:config.repo,timeout:10000});
  const admitted=inspectUnsignedArchive(config,{targetJobId:owner,source:nativeSource,version,build});
  if(admitted.archiveSha256!==scope.archiveSha256||admitted.cloudBuildId!==scope.cloudBuildId||fileHash(path.join(output,'cloud/native-archive.tar.gz'))!==scope.archiveSha256)throw Error('Retained unsigned provenance changed');
  const ipa=path.join(output,'ios/AglitAI.ipa');const st=fs.lstatSync(ipa);
  if(!st.isFile()||st.isSymbolicLink()||fs.realpathSync(ipa)!==ipa||st.size>250000000||fileHash(ipa)!==complete.ipaSha256)throw Error('Signed IPA changed');
  const plist=execFileSync('unzip',['-p',ipa,'Payload/AglitAI.app/Info.plist'],{maxBuffer:1000000,timeout:10000});
  const info=JSON.parse(execFileSync('plutil',['-convert','json','-o','-','-'],{input:plist,encoding:'utf8',maxBuffer:1000000,timeout:10000}));
  if(info.CFBundleIdentifier!=='ai.aglit.mobile'||info.CFBundleShortVersionString!==version||String(info.CFBundleVersion)!==build)throw Error('Signed native identity changed');
  candidates.push({scope,complete,output,ipa});
 }
 if(!candidates.length)return null;if(candidates.length!==1)throw Error('Ambiguous completed retained release');
 const {scope,complete,output,ipa}=candidates[0],env={...process.env};
 for(const name of ['.env.shared','.env.production','.env.local','packages/mobile-app/.env.local']){const file=path.join(config.operatorConfigRoot,name);if(fs.existsSync(file))Object.assign(env,parseEnv(fs.readFileSync(file,'utf8')));}
 const keyPath=env.APP_STORE_CONNECT_KEY_PATH||env.APP_STORE_CONNECT_PRIVATE_KEY_PATH||env.ASC_KEY_PATH;
 const inline=env.APP_STORE_CONNECT_PRIVATE_KEY||env.ASC_PRIVATE_KEY;
 const key=inline?inline.replace(/\\n/g,'\n'):fs.readFileSync(path.isAbsolute(keyPath)?keyPath:path.resolve(config.operatorConfigRoot,'packages/mobile-app',keyPath),'utf8');
 const now=Math.floor(Date.now()/1000),head=Buffer.from(JSON.stringify({alg:'ES256',kid:env.APP_STORE_CONNECT_KEY_ID||env.ASC_KEY_ID,typ:'JWT'})).toString('base64url'),body=Buffer.from(JSON.stringify({iss:env.APP_STORE_CONNECT_ISSUER_ID||env.ASC_ISSUER_ID,aud:'appstoreconnect-v1',iat:now,exp:now+120})).toString('base64url');
 const unsigned=head+'.'+body,token=unsigned+'.'+crypto.sign('sha256',Buffer.from(unsigned),{key,dsaEncoding:'ieee-p1363'}).toString('base64url');
 const get=async p=>{const r=await fetch('https://api.appstoreconnect.apple.com/v1'+p,{headers:{Authorization:'Bearer '+token},signal:AbortSignal.timeout(15000)});if(!r.ok)throw Error('Apple observation unavailable');return r.json();};
 const builds=await get('/builds?filter[app]=6754395814&filter[preReleaseVersion.platform]=IOS&filter[version]='+build+'&limit=2');
 if(builds.links?.next||builds.data?.length!==1||builds.meta?.paging?.total!==1)throw Error('Ambiguous Apple build');
 const b=builds.data[0];if(!uuid.test(b.id)||b.attributes.version!==build||b.attributes.processingState!=='VALID'||b.attributes.expired!==false)throw Error('Apple native build unavailable');
 const [train,beta,groups]=await Promise.all([get('/builds/'+b.id+'/preReleaseVersion'),get('/builds/'+b.id+'/buildBetaDetail'),get('/apps/6754395814/betaGroups?limit=200')]);
 const uploadedAt=Date.parse(b.attributes.uploadedDate);
 if(train.data?.attributes?.version!==version||beta.data?.attributes?.internalBuildState!=='IN_BETA_TESTING'||groups.links?.next||scope.internalGroupIds.some(id=>!groups.data?.some(g=>g.id===id&&g.attributes?.isInternalGroup===true))||!Number.isSafeInteger(uploadedAt)||uploadedAt<scope.createdAt-60000||uploadedAt>complete.completedAt+60000)throw Error('Apple release completion does not match retained receipt');
 if(JSON.stringify(record(path.join(output,'retained-release.json')))!==JSON.stringify(scope)||JSON.stringify(record(path.join(output,'release-complete.json')))!==JSON.stringify(complete)||fileHash(ipa)!==complete.ipaSha256||fileHash(path.join(output,'cloud/native-archive.tar.gz'))!==scope.archiveSha256)throw Error('Completed release changed during observation');
 return {nativeSourceSha:nativeSource,archiveSha256:scope.archiveSha256,ipaSha256:complete.ipaSha256,appleBuildId:b.id,uploadedAt,verifiedAt:Date.now()};
}
module.exports={inspect};
if(require.main===module){(async()=>{const raw=fs.readFileSync(0,'utf8');if(Buffer.byteLength(raw)>16000)throw Error('Input exceeds bound');const {job,version,build}=JSON.parse(raw),config=JSON.parse(fs.readFileSync(process.env.AGLIT_PIPELINE_RUNNER_CONFIG,'utf8'));console.log(JSON.stringify(await inspect(config,job,version,build)));})().catch(()=>{console.error('Completed external release remains unverified');process.exitCode=1;});}
