#!/usr/bin/env node
'use strict';
// Explicit operator recovery. Inspection is read-only; apply only settles the
// exact partial operation locally. Neither mode runs Wrangler or resumes it.
const fs=require('node:fs'),path=require('node:path'),os=require('node:os');
const {spawnSync}=require('node:child_process');
const {DatabaseSync}=require('node:sqlite');
const files=require('../../../../scripts/deploy/package-receipt-files.cjs');
const dispatch=require('../../../pipeline-app/scripts/package-cd-dispatcher.cjs');
const commandRoot=path.resolve(__dirname,'../../../..');
let root=commandRoot;
let phase='arguments';
const need=value=>{if(!value)throw Error('Reconciliation held');};
const json=file=>{const held=files.read(file);need(held);return {held,value:JSON.parse(held.bytes)};};
function sourceBytes(file){
  files.canonical(file);const before=fs.lstatSync(file,{bigint:true}),stamp=s=>[s.dev,s.ino,s.uid,s.mode,s.nlink,s.size,s.mtimeNs,s.ctimeNs].map(String).join(':');
  need(before.isFile()&&before.uid===BigInt(process.getuid())&&before.nlink===1n&&!(before.mode&0o022n)&&before.size>0n&&before.size<=262144n);
  const fd=fs.openSync(file,fs.constants.O_RDONLY|(fs.constants.O_NOFOLLOW||0));
  try{need(stamp(fs.fstatSync(fd,{bigint:true}))===stamp(before));const bytes=fs.readFileSync(fd);need(BigInt(bytes.length)===before.size&&stamp(fs.fstatSync(fd,{bigint:true}))===stamp(before)&&stamp(fs.lstatSync(file,{bigint:true}))===stamp(before));return bytes;}finally{fs.closeSync(fd);}
}
function command(executable,args,maximum=2*1024*1024,cwd=root){
  const result=spawnSync(executable,args,{cwd,encoding:'utf8',timeout:10000,maxBuffer:maximum,env:{...process.env,GIT_OPTIONAL_LOCKS:'0',GIT_TERMINAL_PROMPT:'0'}});
  need(!result.error&&result.signal===null);return result;
}
function noSourceUsers(){
  const ps=command('/bin/ps',['-ww','-axo','pid=,command=']);need(ps.status===0&&!ps.stderr);
  for(const line of ps.stdout.trim().split('\n')){
    const match=line.match(/^\s*(\d+)\s+(.*)$/);need(match);
    if(Number(match[1])!==process.pid&&Number(match[1])!==ps.pid&&match[2].includes(root))need(false);
  }
  const list=command('/usr/sbin/lsof',['-nP','-a','-u',String(process.getuid()),'-d','cwd','-Fpn']);
  need(list.status===0&&!list.stderr);let pid,record='pid',ownDirectorySeen=false;const seenPids=new Set();
  for(const line of list.stdout.trim().split('\n')){
    if(!line)continue;
    if(/^p\d+$/.test(line)){need(record==='pid');pid=Number(line.slice(1));need(Number.isSafeInteger(pid)&&pid>0&&!seenPids.has(pid));seenPids.add(pid);record='cwd';}
    else if(line==='fcwd'){need(record==='cwd');record='path';}
    else if(line.startsWith('n')){need(record==='path');const directory=line.slice(1);need(path.isAbsolute(directory));const scoped=directory===root||directory.startsWith(root+path.sep);if(pid===process.pid&&scoped)ownDirectorySeen=true;if(pid!==process.pid&&pid!==list.pid&&scoped)need(false);record='pid';}
    else need(false);
  }
  need(ownDirectorySeen&&record==='pid');
}
async function main(){
  const [mode,operationId,intentSha256,attemptId,sourceCommit,operatorSourceCommit,...extra]=process.argv.slice(2);
  need(extra.length===0&&['inspect','apply'].includes(mode)&&/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/.test(operationId||'')&&/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/.test(attemptId||'')&&/^[a-f0-9]{64}$/.test(intentSha256||'')&&/^[a-f0-9]{40}$/.test(sourceCommit||'')&&(operatorSourceCommit===undefined||/^[a-f0-9]{40}$/.test(operatorSourceCommit))&&process.platform==='darwin');
  phase='operator-source';
  files.directory(commandRoot);
  const assertOperatorSource=()=>{
    const head=command('git',['--no-optional-locks','rev-parse','HEAD'],1024,commandRoot),status=command('git',['--no-optional-locks','-c','core.fsmonitor=false','status','--porcelain','--untracked-files=normal'],2*1024*1024,commandRoot);
    need(head.status===0&&head.stdout.trim()===(operatorSourceCommit??sourceCommit)&&status.status===0&&!status.stdout);
    const script=command('git',['--no-optional-locks','show',(operatorSourceCommit??sourceCommit)+':packages/public-api/infra/scripts/reconcile-production.cjs'],262144,commandRoot);
    need(script.status===0&&sourceBytes(__filename).equals(Buffer.from(script.stdout)));
  };
  assertOperatorSource();
  phase='original-configuration';
  const configFile=path.join(os.homedir(),'.aglit-ai/package-cd/config.json'),config=json(configFile);
  const target=config.value.targets?.find(value=>value.id==='public-api');
  need(config.value.report?.key==='package-cd:agle'&&typeof target?.directory==='string'&&path.isAbsolute(target.directory)&&target.package==='packages/public-api'&&path.isAbsolute(config.value.stateDirectory));
  root=target.directory;files.directory(root);need(commandRoot===root||operatorSourceCommit!==undefined);
  const stateDirectory=config.value.stateDirectory,laneFile=path.join(stateDirectory,'package-dispatch/public-api-lease.sqlite');
  need(fs.existsSync(laneFile));
  const lane=dispatch.acquirePackageLane(stateDirectory,'public-api');need(!lane.busy);
  let journal;
  try{
    phase='publisher-custody';
    const file=path.join(stateDirectory,'package-dispatch/journal.sqlite');files.canonical(file);
    const stat=fs.lstatSync(file);need(stat.isFile()&&stat.nlink===1&&stat.uid===process.getuid()&&!(stat.mode&0o077));
    journal=new DatabaseSync(file,{readOnly:true});
    const select=journal.prepare('SELECT * FROM attempts WHERE id=?'),original=select.get(attemptId);
    need(original&&original.owner==='public-api'&&original.status==='closed'&&original.exit_signal===null&&Number.isInteger(original.exit_code)&&Number.isSafeInteger(original.worker_pid)&&original.worker_pid>1&&typeof original.worker_birth==='string'&&original.worker_birth&&Number.isFinite(Date.parse(original.finished_at)));
    const capsule=path.join(root,'.deploy-state/public-api-production',operationId),intent=json(path.join(capsule,'intent.json'));
    need(intent.held.sha256===intentSha256&&original.source_commit===intent.value.snapshot?.sourceCommit&&Date.parse(original.created_at)<=intent.value.startedAt&&Date.parse(original.finished_at)>=intent.value.startedAt);
    const assertNativeClosure=()=>{
      assertOperatorSource();
      files.unchanged(configFile,config.held);files.unchanged(path.join(capsule,'intent.json'),intent.held);
      need(JSON.stringify(select.get(attemptId))===JSON.stringify(original));
      const owner=journal.prepare('SELECT active_id FROM owners WHERE owner=?').get('public-api');need(owner&&owner.active_id===null);
      const pid=command('/bin/ps',['-p',String(original.worker_pid),'-o','lstart='],1024);
      need(pid.status===1&&!pid.stdout.trim()&&!pid.stderr.trim()||pid.status===0&&/^[A-Za-z]{3} [A-Za-z]{3}\s+\d{1,2} \d{2}:\d{2}:\d{2} \d{4}$/.test(pid.stdout.trim())&&pid.stdout.trim()!==original.worker_birth);
      const head=command('git',['--no-optional-locks','rev-parse','HEAD'],1024),status=command('git',['--no-optional-locks','-c','core.fsmonitor=false','status','--porcelain','--untracked-files=normal']);
      need(head.status===0&&head.stdout.trim()===sourceCommit&&status.status===0&&!status.stdout);
      noSourceUsers();
      return {kind:'aglit-public-api-publisher-closure-v1',operationId,attemptId,sourceCommit:original.source_commit,workerPid:original.worker_pid,workerBirth:original.worker_birth,finishedAt:original.finished_at,observedAt:Date.now()};
    };
    phase='data-contract';assertNativeClosure();
    // A separately reviewed operator checkout may supply the CLI reader, but
    // recovery still uses the original target's unchanged receipt protocol.
    // Its package lane, data directory, provider context and source stay bound
    // to the private original configuration; no runtime path is substituted.
    if(commandRoot!==root){
      for(const relative of ['packages/public-api/infra/scripts/production-receipt.cjs','packages/public-api/infra/scripts/production-evidence.cjs','scripts/deploy/package-receipt-files.cjs','packages/pipeline-app/scripts/package-cd-dispatcher.cjs']){
        const expected=command('git',['--no-optional-locks','show',(operatorSourceCommit??sourceCommit)+':'+relative],262144,commandRoot);
        const actual=command('git',['--no-optional-locks','show',sourceCommit+':'+relative],262144,root);
        need(expected.status===0&&actual.status===0&&expected.stdout===actual.stdout&&sourceBytes(path.join(commandRoot,relative)).equals(Buffer.from(expected.stdout))&&sourceBytes(path.join(root,relative)).equals(Buffer.from(actual.stdout)));
      }
    }
    const {reconcilePendingPublication}=require(path.join(root,'packages/public-api/infra/scripts/production-receipt.cjs'));
    phase='partial-publication-proof';
    const result=await reconcilePendingPublication({operationId,intentSha256,apply:mode==='apply',assertNativeClosure});
    console.log(JSON.stringify({...result,operatorSourceCommit:operatorSourceCommit??sourceCommit,targetSourceCommit:sourceCommit}));
  }finally{journal?.close();lane.close();}
}
main().catch(()=>{console.error(JSON.stringify({kind:'public-api-reconciliation-held',phase}));process.exitCode=1;});
