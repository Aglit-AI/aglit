'use strict';
// Read-only closure of an original Mac host BUILD which never made a candidate.
// No installer admission, publication, retry, deletion or device connection.
const fs=require('node:fs'),path=require('node:path'),crypto=require('node:crypto');
const {execFileSync,spawnSync}=require('node:child_process');
const {buildWorkspace}=require('./pipeline-build-workspace.cjs');
const {pipelineRoot}=require('./pipeline-build-lane.cjs');
const sha=bytes=>crypto.createHash('sha256').update(bytes).digest('hex');
const stamp=s=>[s.dev,s.ino,s.size,s.mode,s.uid,s.nlink,s.mtimeMs,s.ctimeMs].join(':');
function read(file,maximum=65536,privateFile=true){
 const before=fs.lstatSync(file);
 if(!before.isFile()||before.isSymbolicLink()||before.nlink!==1||before.uid!==process.getuid()||before.mode&(privateFile?0o077:0o022)||before.size<1||before.size>maximum||fs.realpathSync(file)!==file)throw Error('Original protected host inspection input required');
 const fd=fs.openSync(file,fs.constants.O_RDONLY|fs.constants.O_NOFOLLOW);
 try{const bytes=fs.readFileSync(fd);if(stamp(before)!==stamp(fs.fstatSync(fd))||stamp(before)!==stamp(fs.lstatSync(file)))throw Error('Host inspection input changed');return bytes;}finally{fs.closeSync(fd);}
}
function absent(file){try{fs.lstatSync(file);}catch(error){if(error.code==='ENOENT')return;throw error;}throw Error('Host candidate or active ownership remains; preserve original attempt');}
function emptyOutput(directory){try{const st=fs.lstatSync(directory);if(!st.isDirectory()||st.isSymbolicLink()||st.uid!==process.getuid()||st.mode&0o077||fs.realpathSync(directory)!==directory||fs.readdirSync(directory).length)throw Error('Retained host outputs preserve quarantine');}catch(error){if(error.code!=='ENOENT')throw error;}}
function ownerAbsent(pid){try{process.kill(pid,0);}catch(error){if(error.code==='ESRCH')return;throw error;}throw Error('Original host worker is still present');}
function closed(value,keys){if(!value||typeof value!=='object'||Array.isArray(value)||Object.keys(value).sort().join(',')!==keys.slice().sort().join(','))throw Error('Closed original host build metadata required');}
function validateManifest(m,job,workspace,source){
 closed(m,['version','jobId','source','state','buildMode','outputs','createdAt','ownerPid','children','finished','hostOutputPlan']);
 if(m.version!==2||m.jobId!==job.targetJobId||m.source!==job.sha||m.state!=='failed'||m.buildMode!=='host-controller'||m.outputs!==workspace.outputs||m.finished!==true||!Array.isArray(m.children)||m.children.length||!Number.isSafeInteger(m.ownerPid)||m.ownerPid<2||!Number.isSafeInteger(m.createdAt)||m.createdAt<1||m.createdAt>job.expectedUpdatedAt)throw Error('Original finished unsealed host build required');
 const p=m.hostOutputPlan;closed(p,['version','jobId','source','sourceRoot','createdAt','paths']);
 const expected=[path.join(source,'packages/host-app/.build/customer-controller-'+job.targetJobId),path.join(source,'release/customer-'+job.targetJobId)];
 if(p.version!==1||p.jobId!==m.jobId||p.source!==m.source||p.sourceRoot!==source||!Number.isSafeInteger(p.createdAt)||p.createdAt<m.createdAt||p.createdAt>Date.now()||JSON.stringify(p.paths)!==JSON.stringify(expected))throw Error('Original early host output plan required');
 return expected;
}
function nativeEmpty(exe,args){const r=spawnSync(exe,args,{encoding:'utf8',timeout:5000,maxBuffer:65536});if(r.error||r.status!==1||r.stdout||r.stderr)throw Error('Native host references are active or unknown');}
function nativeListener(config,configPath,configBytes){
 const file=process.env.AGLIT_PIPELINE_LISTENER_HANDOFF;
 if(typeof file!=='string'||file!==path.join(config.stateDirectory,'listener-handoffs',path.basename(file))||!/^[-a-f0-9]{36}-build\.json$/.test(path.basename(file)))throw Error('Original private build listener handoff required');
 const bytes=read(file),handoff=JSON.parse(bytes),p=handoff.plan;
 if(handoff.phase!=='verified'||p?.listenerKind!=='build'||p.jobId+'-build.json'!==path.basename(file)||p.deviceId!=='6274c588cc041450'||p.physicalHost!=='allens-macbook-pro.tailnet.ts.net'||p.configurationPath!==configPath||p.configurationSha256!==sha(configBytes)||p.sourceRoot!==path.resolve(__dirname,'../..')||p.newScript!==path.join(__dirname,'pipeline-runner.cjs')||p.newScriptSha256!==sha(read(p.newScript,2*1024**2,false)))throw Error('Verified original canonical Mac listener required');
 const pid=Number(read(path.join(config.stateDirectory,'build-runner.lock'),32,false).toString().trim());if(!Number.isSafeInteger(pid)||pid<2)throw Error('Original native build listener owner required');
 const parent=execFileSync('/bin/ps',['-p',String(process.ppid),'-o','ppid=,command='],{encoding:'utf8',timeout:5000,maxBuffer:65536}).trim().match(/^(\d+)\s+(.+)$/);
 if(!parent||Number(parent[1])!==pid||parent[2]!==process.execPath+' '+p.newScript+' execute-build')throw Error('Inspection must remain the original canonical build listener child');
 const listenerCommand=execFileSync('/bin/ps',['-p',String(pid),'-o','command='],{encoding:'utf8',timeout:5000,maxBuffer:65536}).trim();if(listenerCommand!==process.execPath+' '+p.newScript+' listen-builds')throw Error('Original native listener command changed');
 const birth=execFileSync('/bin/ps',['-p',String(pid),'-o','lstart='],{encoding:'utf8',timeout:5000,maxBuffer:4096}).trim();if(!birth)throw Error('Original native listener birth unavailable');
 return {proof:{jobId:p.jobId,source:p.source,planDigest:handoff.planDigest,pid,birthDigest:sha(birth),ticket:handoff.ticket},unchanged:()=>{if(!read(file).equals(bytes)||!read(configPath).equals(configBytes)||Number(read(path.join(config.stateDirectory,'build-runner.lock'),32,false).toString().trim())!==pid)throw Error('Original listener profile changed during inspection');}};
}
function inspect(config,configPath,job){
 if(process.platform!=='darwin'||process.arch!=='arm64'||job.action!=='reconcile'||job.reconciliationTargetAction!=='build'||job.deploymentTarget!=='host-controller'||!Array.isArray(job.deviceIds)||job.deviceIds.length||typeof job.targetJobId!=='string'||!/^[a-f0-9-]{36}$/.test(job.targetJobId)||typeof job.sha!=='string'||!/^[a-f0-9]{40}$/.test(job.sha)||!Number.isSafeInteger(job.expectedUpdatedAt)||job.expectedUpdatedAt<1)throw Error('Exact stopped Mac host build inspection required');
 const configBytes=read(configPath);if(JSON.stringify(JSON.parse(configBytes))!==JSON.stringify(config))throw Error('Original inspection profile changed');
 const listener=nativeListener(config,configPath,configBytes),workspace=buildWorkspace(config,job.targetJobId),bytes=read(workspace.manifest),m=JSON.parse(bytes);
 const abi=`${process.platform}-${process.arch}-node${process.versions.node.split('.')[0]}-host-source-v4`,lane=path.join(pipelineRoot(config),'host-app',abi),source=m.hostOutputPlan?.sourceRoot;
 if(![path.join(lane,'reusable-v1/source'),path.join(lane,'sources',job.sha,'source')].includes(source)||fs.realpathSync(source)!==source)throw Error('Original canonical host source required');
 const outputs=validateManifest(m,job,workspace,source),ownerFile=path.join(path.dirname(source),'source-owner.json'),ownerBytes=read(ownerFile);
 if(!require('./pipeline-source-owner.cjs').sourceOwnerMatches(config,source,JSON.parse(ownerBytes)))throw Error('Original host source custody changed');
 const assertHead=()=>{const head=execFileSync('git',['--no-optional-locks','-C',source,'rev-parse','HEAD'],{encoding:'utf8',timeout:5000,maxBuffer:4096}).trim();if(head!==job.sha)throw Error('Original host source revision changed');};
 const release=path.join(config.stateDirectory,'host-controller-releases',job.targetJobId);
 const assertClosed=()=>{
  assertHead();ownerAbsent(m.ownerPid);absent(path.join(lane,'.build-lock'));for(const target of [...outputs,release,release+'.json'])absent(target);emptyOutput(workspace.outputs);
  if(!read(workspace.manifest).equals(bytes)||!read(ownerFile).equals(ownerBytes))throw Error('Original host evidence changed during inspection');listener.unchanged();
 };
 assertClosed();
 nativeEmpty('/usr/bin/pgrep',['-f',job.targetJobId]);
 nativeEmpty('/usr/sbin/lsof',['-nP','-a','-d','cwd','-Fpn','--',source]);
 nativeEmpty('/usr/sbin/lsof',['-nP','+D',workspace.root,'-Fpn']);
 assertClosed();
 return {targetJobId:job.targetJobId,expectedUpdatedAt:job.expectedUpdatedAt,checkedAt:Date.now(),runnerState:'idle',devices:[],hostBuild:{source:job.sha,manifestSha256:sha(bytes),outputPlanSha256:sha(JSON.stringify(m.hostOutputPlan)),ownerPid:m.ownerPid,manifestFinished:true,childrenClosed:true,outputsAbsent:true,releaseAbsent:true,nativeListener:listener.proof}};
}
module.exports={validateManifest,inspect};
if(require.main===module){let input='';process.stdin.setEncoding('utf8');process.stdin.on('data',chunk=>{input+=chunk;if(Buffer.byteLength(input)>128000)throw Error('Host inspection input exceeds bound');});process.stdin.on('end',()=>{try{const configPath=process.env.AGLIT_PIPELINE_RUNNER_CONFIG,config=JSON.parse(read(configPath));process.stdout.write(JSON.stringify(inspect(config,configPath,JSON.parse(input))));}catch{process.stderr.write('Stopped host build evidence is active, retained or unknown; original quarantine preserved\n');process.exitCode=1;}});}
