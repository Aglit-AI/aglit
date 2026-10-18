'use strict';
// The existing resource runner owns authorization and the machine-heavy lease.
// This adapter never replaces Mike, its accounts, or an existing model process.
const fs=require('node:fs'),path=require('node:path'),crypto=require('node:crypto');
const {execFileSync,spawnSync}=require('node:child_process');
const {createRequire}=require('node:module');
const HOST='mike.tailnet.ts.net',USER='aglit',DEVICE='17c125cde5b5f413',PUBLIC='https://models.aglit.ai';
const ACCOUNT='8ccd8a0c0c37fbe50594937c55680004';
function assertMike(config){
 const root=path.resolve(__dirname,'../..');
 const rows=JSON.parse(fs.readFileSync(path.join(root,'packages/pipeline-app/data/managed-device-registry.json')));
 const d=rows.filter(d=>d.deviceId===DEVICE);
 if(d.length!==1||(d[0].rolloutHostDns||d[0].dns)!==HOST||d[0].platform!=='mac'||!d[0].deviceIdentity?.publicKeyFingerprint)throw Error('Original registered Mike required');
}
const probe=String.raw`import base64,datetime,glob,hashlib,json,os,plistlib,re,shlex,stat,subprocess
rows=[];tunnel=None
files=glob.glob(os.path.expanduser('~/Library/LaunchAgents/ai.aglit.model-proxy*.plist'))
if len(files)>32:raise RuntimeError('bounded service inventory exceeded')
keep=['MODEL_PROXY_CODEX_HOMES','MODEL_PROXY_CODEX_ACCOUNT_HOMES_JSON','MODEL_PROXY_CODEX_ACCOUNT_POOLS_JSON','MODEL_PROXY_CODEX_RETRY_AFTER_QUOTA_ROTATION','MODEL_PROXY_CODEX_DISABLE_FAST_PRIORITY_SERVICE_TIER','MODEL_PROXY_RESPONSES_STATEFUL_REWRITE','MODEL_PROXY_CODEX_RESPONSES_COMPACT_THRESHOLD_TOKENS','MODEL_PROXY_CODEX_FORCE_REASONING_EFFORT']
for file in files:
 st=os.lstat(file)
 if not stat.S_ISREG(st.st_mode) or st.st_uid!=os.getuid() or st.st_mode&0o022 or st.st_size>131072:raise RuntimeError('service selector custody unavailable')
 with open(file,'rb') as f:p=plistlib.load(f)
 args=p.get('ProgramArguments',[]);label=p.get('Label');env=p.get('EnvironmentVariables',{})
 if label=='ai.aglit.model-proxy-tunnel':
  token=env.get('TUNNEL_TOKEN')
  if '--token' in args:token=args[args.index('--token')+1]
  if not token:
   token_file=os.path.expanduser('~/aglit-model-proxy-service/model-proxy-tunnel.token')
   if os.path.isfile(token_file):
    ts=os.lstat(token_file)
    if not stat.S_ISREG(ts.st_mode) or ts.st_uid!=os.getuid() or ts.st_mode&0o077 or ts.st_nlink!=1 or ts.st_size>16384:raise RuntimeError('original tunnel token custody unavailable')
    token=open(token_file).read().strip()
  if token:
   try:
    t=json.loads(base64.b64decode(token+'='*(-len(token)%4))).get('t')
    if re.fullmatch(r'[a-f0-9-]{36}',str(t)):tunnel=t
   except Exception:pass
 work=p.get('WorkingDirectory','');port=env.get('MODEL_PROXY_PORT')
 if not port or not str(port).isdigit() or not re.fullmatch(r'ai\.aglit\.model-proxy[A-Za-z0-9._-]*',str(label)):continue
 if not work.startswith('/Users/aglit/') or not work.endswith('/current') or any(x in work for x in ['..','\n','\r','$',chr(96)]):raise RuntimeError('original service path unavailable')
 file=work+'/release-manifest.json';st=os.stat(file)
 if not stat.S_ISREG(st.st_mode) or st.st_uid!=os.getuid() or st.st_mode&0o022 or st.st_size>32768:raise RuntimeError('service manifest custody unavailable')
 m=json.load(open(file));selected={k:m.get(k) for k in ['name','version','releaseId','sourceCommit','nodeVersion','codexVersion']}
 if selected['name']!='@aglit-ai/model-proxy-service':raise RuntimeError('original service manifest unavailable')
 native=subprocess.run(['/bin/launchctl','print','gui/'+str(os.getuid())+'/'+label],capture_output=True,text=True,timeout=4)
 pid_match=re.search(r'^\s*pid = (\d+)\s*$',native.stdout,re.M);pid=int(pid_match[1]) if pid_match else None
 serving=False;server_hash=None
 if native.returncode==0 and pid:
  try:
   listeners=subprocess.run(['/usr/sbin/lsof','-nP','-iTCP:'+str(port),'-sTCP:LISTEN','-t'],capture_output=True,text=True,timeout=5)
   command=subprocess.check_output(['/bin/ps','-p',str(pid),'-o','command='],text=True,timeout=5).strip()
   born=subprocess.check_output(['/bin/ps','-p',str(pid),'-o','lstart='],text=True,timeout=5,env={**os.environ,'LC_ALL':'C'}).strip()
   birth=datetime.datetime.strptime(born,'%a %b %d %H:%M:%S %Y').timestamp()
   actual=shlex.split(command);server=os.path.realpath(work+'/src/server.js');release=os.path.realpath(work);ss=os.stat(server)
   server_hash=hashlib.sha256(open(server,'rb').read()).hexdigest()
   serving=set(listeners.stdout.split())=={str(pid)} and len(actual)==2 and len(args)==2 and os.path.realpath(actual[0])==os.path.realpath(args[0]) and os.path.realpath(actual[1])==server and os.path.realpath(args[1])==server and server==release+'/src/server.js' and os.path.basename(release)==selected['releaseId'] and ss.st_uid==os.getuid() and not ss.st_mode&0o022 and max(ss.st_ctime,st.st_ctime,os.lstat(work).st_ctime)<=birth+1
  except Exception:pass
 if selected['sourceCommit'] and (not serving or m.get('serverSha256')!=server_hash):selected['sourceCommit']=None
 rows.append({'label':label,'directory':work[:-len('/current')],'port':int(port),'http2Port':int(env.get('MODEL_PROXY_HTTP2_PORT','0')),'running':native.returncode==0 and bool(pid),'serving':serving,'pid':pid,'serverSha256':server_hash,'node':args[0] if args else None,'release':selected,'environment':{k:env[k] for k in keep if k in env}})
print(json.dumps({'version':1,'tunnelId':tunnel,'instances':rows}))`;
function discover(config){
 assertMike(config);
 try{
  const raw=execFileSync('ssh',['-o','BatchMode=yes','-o','StrictHostKeyChecking=yes','-o','ConnectTimeout=8',USER+'@'+HOST,'/usr/bin/python3 -'],{input:probe,encoding:'utf8',timeout:30000,maxBuffer:131072,stdio:['pipe','pipe','pipe']});
  const x=JSON.parse(raw);if(x.version!==1||!Array.isArray(x.instances)||x.instances.length>32)throw Error();return x;
 }catch(error){const stderr=String(error.stderr||'');const reason=['service selector custody unavailable','original service path unavailable','service manifest custody unavailable','original service manifest unavailable','FileNotFoundError','SyntaxError'].find(value=>stderr.includes(value))||'transport-or-protocol-unavailable';console.error(JSON.stringify({modelProxyInventory:{reason}}));throw Error('Original Mike service inventory unavailable');}
}
async function health(base){
 try{const r=await fetch(base+'/health',{signal:AbortSignal.timeout(7000)});if(!r.ok)return null;const x=await r.json();return x?.ok===true&&/^[a-f0-9]{64}$/.test(x.trustedWorkerPublicKeyFingerprint??'')?x:null;}catch{return null;}
}
async function origin(inventory){
 if(!/^[a-f0-9-]{36}$/.test(inventory.tunnelId??''))throw Error('Existing Mike model tunnel unavailable');
 const token=require('./cloudflare-deploy-auth.cjs').resolveCloudflareDeployToken();
 const account=process.env.CLOUDFLARE_ACCOUNT_ID||ACCOUNT;
 if(account!==ACCOUNT)throw Error('Original Aglit Cloudflare account required');
 const endpoint='https://api.cloudflare.com/client/v4/accounts/'+account+'/cfd_tunnel/'+inventory.tunnelId+'/configurations';
 const r=await fetch(endpoint,{headers:{Authorization:'Bearer '+token},signal:AbortSignal.timeout(15000)}),x=await r.json();
 const routes=x?.result?.config?.ingress?.filter(route=>route.hostname==='models.aglit.ai');
 if(!r.ok||x.success!==true||!Array.isArray(routes)||routes.length!==1)throw Error('Original model route unavailable');
 const match=/^http:\/\/(?:127\.0\.0\.1|localhost):(\d+)$/.exec(routes[0].service??'');
 const services=inventory.instances.filter(s=>s.port===Number(match?.[1])&&s.running&&s.serving);
 if(!match||services.length!==1)throw Error('Original running Mike origin unavailable');
 return{instance:services[0],token,account,tunnelId:inventory.tunnelId};
}
function assertServingCandidate({config,source,jobId,port,directory,label,serverSha256}){
 const inventory=discover(config),rows=inventory.instances.filter(s=>s.label===label&&s.port===port);
 if(rows.length!==1||!rows[0].serving||rows[0].directory!==directory||rows[0].release.sourceCommit!==source||rows[0].release.releaseId!=='pipeline-'+source.slice(0,12)+'-'+jobId||rows[0].serverSha256!==serverSha256)throw Error('Exact original Mike candidate listener/process/source proof required');
 return rows[0];
}
async function observe(config){
 const status={checkedAt:Date.now(),physicalHost:HOST,state:'unknown',publicHealthy:false,serviceHealthy:null,releaseId:null,version:null,sourceCommit:null,originPort:null,trustedWorkerFingerprint:null,reason:'routing-unverified'};
 const publicHealth=await health(PUBLIC);status.publicHealthy=Boolean(publicHealth);status.trustedWorkerFingerprint=publicHealth?.trustedWorkerPublicKeyFingerprint??null;
 let inventory;try{inventory=discover(config);}catch{status.reason='mike-unavailable';return status;}
 let current;try{current=await origin(inventory);}catch(error){const reason=['Existing Mike model tunnel unavailable','Original model route unavailable','Original running Mike origin unavailable','Original Aglit Cloudflare account required'].includes(error.message)?error.message:'credential-or-routing-unavailable';console.error(JSON.stringify({modelProxyOrigin:{reason}}));if(!publicHealth){status.state='unhealthy';status.reason='public-unhealthy';}return status;}
 const instance=current.instance,local=await health('http://'+HOST+':'+instance.port),release=instance.release;
 if(!/^[A-Za-z0-9._-]{1,128}$/.test(release.releaseId??'')||!/^\d+\.\d+\.\d+$/.test(release.version??''))return status;
 status.releaseId=release.releaseId;status.version=release.version;status.sourceCommit=/^[a-f0-9]{40}$/.test(release.sourceCommit??'')?release.sourceCommit:null;status.originPort=instance.port;status.serviceHealthy=Boolean(local);
 status.state='unhealthy';status.reason=!publicHealth?'public-unhealthy':!local?'service-unhealthy':local.trustedWorkerPublicKeyFingerprint!==publicHealth.trustedWorkerPublicKeyFingerprint?'identity-mismatch':'none';
 if(status.reason==='none')status.state='healthy';status.checkedAt=Date.now();return status;
}
function compile(config,root,{noEmit=false}={}){
 assertMike(config);
 const dep=config.modelProxyCompilerRoot||config.runnerDependencyRoot||config.repo;
 if(!path.isAbsolute(dep)||fs.realpathSync(dep)!==dep)throw Error('Canonical provisioned compiler root required');
 const receiptFile=path.join(path.dirname(dep),'dependencies.json'),receiptStat=fs.lstatSync(receiptFile);
 if(!receiptStat.isFile()||receiptStat.isSymbolicLink()||receiptStat.nlink!==1||receiptStat.size>65536||receiptStat.mode&0o077||process.getuid&&receiptStat.uid!==process.getuid())throw Error('Protected completed compiler receipt required');
 const receipt=JSON.parse(fs.readFileSync(receiptFile));
 const owner=JSON.parse(fs.readFileSync(path.join(path.dirname(dep),'source-owner.json')));
 if(!require('./pipeline-source-owner.cjs').sourceOwnerMatches(config,dep,owner)||execFileSync('git',['--no-optional-locks','-C',dep,'rev-parse','HEAD'],{encoding:'utf8',timeout:5000,stdio:['ignore','pipe','pipe']}).trim()!==receipt.source)throw Error('Original completed compiler source identity required');
 if(receipt.version!==1||!/^[a-f0-9]{40}$/.test(receipt.source??'')||!Number.isSafeInteger(receipt.completedAt))throw Error('Completed native compiler dependencies required');
 const own=createRequire(path.join(dep,'package.json')),manifest=fs.realpathSync(own.resolve('typescript/package.json'));
 const declared=JSON.parse(fs.readFileSync(path.join(root,'package.json'))).devDependencies?.typescript;
 const yamlManifest=fs.realpathSync(own.resolve('yaml/package.json'));
 if(!yamlManifest.startsWith(dep+path.sep))throw Error('Provisioned native lockfile parser required');
 const locks=own('yaml').parseAllDocuments(fs.readFileSync(path.join(root,'pnpm-lock.yaml'),'utf8'),{uniqueKeys:true});
 if(!locks.length||locks.some(d=>d.errors.length))throw Error('Valid frozen compiler lock required');
 const pin=locks.at(-1).toJS({maxAliasCount:0})?.importers?.['.']?.devDependencies?.typescript;
 if(!manifest.startsWith(dep+path.sep)||typeof declared!=='string'||pin?.specifier!==declared||typeof pin.version!=='string'||JSON.parse(fs.readFileSync(manifest)).version!==pin.version)throw Error('Frozen native TypeScript compiler must be provisioned');
 const ts=own('typescript');

 const project=path.join(root,'packages/model-proxy-service/tsconfig.json'),read=ts.readConfigFile(project,ts.sys.readFile);
 if(read.error)throw Error('Model proxy compiler configuration unavailable');
 const parsed=ts.parseJsonConfigFileContent(read.config,ts.sys,path.dirname(project));
 // Follow the service entry's imports. Unmounted host-only vault compatibility
 // exports are outside this native service runtime and must not widen its build.
 const entry=path.join(root,'packages/model-proxy-service/src/server.ts');
 if(!parsed.fileNames.includes(entry))throw Error('Frozen native service entry required');
 const files=[entry];
 const options={...parsed.options,typeRoots:[path.join(dep,'node_modules/@types')],incremental:false,noEmit};
 const program=ts.createProgram(files,options),diagnostics=ts.getPreEmitDiagnostics(program);
 if(diagnostics.length){for(const d of diagnostics.slice(0,20))console.error(JSON.stringify({modelProxyDiagnostic:{code:d.code,file:d.file?path.relative(root,d.file.fileName):null,message:ts.flattenDiagnosticMessageText(d.messageText,' ').slice(0,500)}}));throw Error('Model proxy semantic compilation failed ('+diagnostics.length+' diagnostics)');}
 if(!noEmit&&program.emit().emitSkipped)throw Error('Model proxy runtime emission failed');
 console.log(JSON.stringify({modelProxyCompile:{source:process.env.AGLIT_DEPLOY_SOURCE_REVISION,compiler:ts.version,files:files.length,workspaceInstall:false}}));
}
function child(root,args,env){
 const result=spawnSync(process.execPath,['packages/model-proxy-service/scripts/deploy-mike.mjs',...args],{cwd:root,env,stdio:['ignore','pipe','pipe'],encoding:'utf8',timeout:900000,maxBuffer:1048576});
 // Native deploy logs may contain private account-path metadata; keep them local.
 if(result.error||result.status!==0)throw Error('Existing Mike deployment adapter failed; original processes preserved');
 return result.stdout;
}
async function release({config,root,output,jobId,source}){
 const authorize=async()=>{const a=await require('./pipeline-release-authorize.cjs').authorizePipelineRelease();if(a?.authorized!==true||a.resourceId!=='model-proxy'||a.flowId!=='model-proxy'||a.sourceSha!==source)throw Error('Exact Pipeline model proxy release required');return a;};
 await authorize();
 const inventory=discover(config),current=await origin(inventory),active=current.instance;
 const privateValue=process.env.AGLIT_REMOTE_WORKER_IDENTITY_PRIVATE_KEY;
 if(!privateValue)throw Error('Existing production worker signer required');
 const decoded=Buffer.from(privateValue,'base64'),key=crypto.createPrivateKey(decoded.toString().includes('BEGIN')?decoded:{key:decoded,format:'der',type:'pkcs8'}),publicKey=crypto.createPublicKey(key).export({format:'der',type:'spki'});
 const fingerprint=crypto.createHash('sha256').update(publicKey).digest('hex'),before=await health(PUBLIC);
 if(!before||before.trustedWorkerPublicKeyFingerprint!==fingerprint)throw Error('Production worker and Mike signer must match');
 if(active.release.nodeVersion!=='22.23.2'||!/^\/Users\/aglit\/[A-Za-z0-9/_.-]+\/bin\/node$/.test(active.node??''))throw Error('Existing native Mike runtime required');
 const used=new Set(inventory.instances.flatMap(s=>[s.port,s.http2Port]));
 const start=parseInt(crypto.createHash('sha256').update(jobId).digest('hex').slice(0,4),16)%64;
 const port=Array.from({length:64},(_,i)=>49700+((start+i)%64)*4).find(p=>!used.has(p)&&!used.has(p+2));
 if(!port)throw Error('No unused Pipeline model proxy candidate port');
 const id='pipeline-'+source.slice(0,12)+'-'+jobId,label='ai.aglit.model-proxy.pipeline.'+jobId,directory='/Users/aglit/aglit-model-proxy-pipeline-'+jobId;
 const env={...process.env};delete env.SSHPASS;for(const name of Object.keys(env))if(name.startsWith('MODEL_PROXY_'))delete env[name];
 for(const[name,value]of Object.entries(active.environment)){if(typeof value!=='string'||/[\r\n`$]/.test(value))throw Error('Original service configuration requires native review');env[name]=value;}
 Object.assign(env,{MODEL_PROXY_MIKE_HOST:HOST,MODEL_PROXY_MIKE_USER:USER,MODEL_PROXY_MIKE_SERVICE_DIR:directory,MODEL_PROXY_MIKE_LAUNCHD_LABEL:label,MODEL_PROXY_MIKE_REFERENCE_LAUNCHD_LABEL:active.label,MODEL_PROXY_RELEASE_ID:id,MODEL_PROXY_SOURCE_COMMIT:source,MODEL_PROXY_PORT:String(port),MODEL_PROXY_HTTP2_PORT:String(port+2),MODEL_PROXY_SHARED_NODE_RUNTIME:path.dirname(path.dirname(active.node)),MODEL_PROXY_TRUSTED_WORKER_PUBLIC_KEY:publicKey.toString('base64'),MODEL_PROXY_CLOUDFLARE_TUNNEL_ID:current.tunnelId,CLOUDFLARE_ACCOUNT_ID:current.account,CLOUDFLARE_API_TOKEN:current.token,MODEL_PROXY_EXPECTED_CODEX_HOME_POOL_SIZE:String(before.codexHomePoolSize),MODEL_PROXY_CODEX_DISABLE_FAST_PRIORITY_SERVICE_TIER:before.codexDisableFastPriorityServiceTier?'1':'0'});
 await authorize();child(root,['--new-instance-only'],env);
 const candidate=await health('http://'+HOST+':'+port);
 if(!candidate||candidate.trustedWorkerPublicKeyFingerprint!==fingerprint||candidate.codexHomePoolSize!==before.codexHomePoolSize)throw Error('Isolated Mike candidate did not retain the existing signer and account pool');
 const serverSha256=crypto.createHash('sha256').update(fs.readFileSync(path.join(root,'packages/model-proxy-service/dist/src/server.js'))).digest('hex');
 assertServingCandidate({config,source,jobId,port,directory,label,serverSha256});
 await authorize();const promoted=child(root,['--promote-existing'],env);
 if(!promoted.includes('"promoted": true')||!promoted.includes('"signedResponseVerified": true')||!promoted.includes('"nativeCodexDiscoveryVerified": true')||!promoted.includes('"genericModelsVerified": true')||!promoted.includes('"previousProcessesPreserved": true'))throw Error('Native signed promotion receipt unavailable');
 const observed=await observe(config);
 if(observed.state!=='healthy'||observed.sourceCommit!==source||observed.releaseId!==id||observed.originPort!==port)throw Error('Promoted Mike source and public route did not converge');
 const receipt={kind:'aglit-pipeline-model-proxy-release-v1',jobId,source,physicalHost:HOST,releaseId:id,port,checkedAt:Date.now(),trustedWorkerFingerprint:fingerprint,signedResponseVerified:true,nativeCodexDiscoveryVerified:true,genericModelsVerified:true,previousProcessesPreserved:true};
 fs.writeFileSync(path.join(output,'model-proxy-release.json'),JSON.stringify(receipt)+'\n',{flag:'wx',mode:0o600});
 return'Mike model proxy '+source.slice(0,12)+' promoted after signed inference verification; original accounts and previous service processes preserved';
}
module.exports={observe,compile,release,assertServingCandidate};
if(require.main===module){(async()=>{if(process.argv[2]!=='compile'||process.argv.length!==3)throw Error('Unknown model proxy operation');const config=JSON.parse(fs.readFileSync(process.env.AGLIT_PIPELINE_RUNNER_CONFIG));compile(config,path.resolve(__dirname,'../..'));})().catch(error=>{console.error(error.message);process.exitCode=1});}
