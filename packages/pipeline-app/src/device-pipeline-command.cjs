'use strict';
const {resolveCommandContext}=require('./device-pipeline-execution-context.cjs');
// A detached supervisor preserves real outcomes across API controller restarts.
// It shares the native runner's disk admission and credential-safe command log.
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const {nativePackageManager} = require('../../../scripts/deploy/native-package-manager.cjs');
const storage = require('../scripts/package-cd-storage.cjs');
const {commandLog} = require('../scripts/package-cd-command-log.cjs');
const {readCommandState}=require('./device-pipeline-result.cjs');
const {nativeProcessIdentity}=require('../scripts/package-cd-dispatcher.cjs');
const {buildCacheEnvironment} = require('../../../scripts/deploy/pipeline-build-cache.cjs');
function atomic(file, value) {
  const temporary = file + '.' + crypto.randomUUID() + '.tmp';
  fs.writeFileSync(temporary, JSON.stringify(value), {mode:0o600});
  fs.renameSync(temporary, file);
}
function cacheDirectory(directory){
  for(let current=directory;;current=path.dirname(current)){
    try{const entry=fs.lstatSync(current);if(!entry.isDirectory()||entry.isSymbolicLink())throw Error('Unsafe pipeline compiler cache path');}
    catch(error){if(error.code!=='ENOENT')throw error;}
    if(current===path.parse(current).root)break;
  }
  fs.mkdirSync(directory,{recursive:true,mode:0o700});
  const entry=fs.lstatSync(directory);
  if(typeof process.getuid==='function'&&(entry.uid!==process.getuid()||entry.mode&0o077))throw Error('Private pipeline compiler cache custody required');
}
async function supervise(file) {
  const plan = JSON.parse(fs.readFileSync(file, 'utf8'));
  if (!/^[a-z0-9][a-z0-9:-]{0,127}$/.test(plan.script) || !path.isAbsolute(plan.cwd) || !path.isAbsolute(plan.logPath) ||
    !path.isAbsolute(plan.buildDirectory) || !(plan.cwd===plan.buildDirectory||plan.cwd.startsWith(plan.buildDirectory+path.sep))) throw Error('Invalid admitted command');
  if (plan.shellCommand !== undefined && (plan.script !== 'exec' || typeof plan.shellCommand !== 'string' ||
      !plan.shellCommand.trim() || plan.shellCommand.length > 4096 || /[\x00-\x1f\x7f]/.test(plan.shellCommand))) throw Error('Invalid admitted shell command');
  const receipt = {token:plan.token, supervisorPid:process.pid, supervisorIdentity:nativeProcessIdentity(), startedAt:new Date().toISOString(), status:'running'};
  atomic(plan.receiptPath, receipt);
  let commandAdmissionStarted=false;
  try {
    const context = resolveCommandContext(plan.commandContext, plan.nativeEnvironment);
    const inherited = {...context.environment};
    delete inherited.ELECTRON_RUN_AS_NODE;
    // POSIX package scripts resolve Node through PATH even when the supervisor
    // itself was launched with the verified standalone executable.
    if (process.platform !== 'win32') {
      inherited.PATH = [path.dirname(context.executable), inherited.PATH].filter(Boolean).join(path.delimiter);
    }
    for(const key of ['AGLIT_PACKAGE_CD_SOURCE_COMMIT','AGLIT_PACKAGE_CD_STATE_DIRECTORY','AGLIT_PACKAGE_CD_NATIVE_BUILD_INPUT','AGLIT_DEPLOY_CONFIG_ROOT','AGLIT_PIPELINE_RUNNER_CONFIG'])delete inherited[key];
    const toolCache=path.join(plan.cacheDirectory,'tool-cache'),outputs=path.join(plan.cacheDirectory,'outputs');
    if (!plan.shellCommand) cacheDirectory(outputs);
    const compilerEnvironment=plan.shellCommand?{}:buildCacheEnvironment(toolCache,plan.buildDirectory,outputs);
    const runtimeCache=path.join(toolCache,'runtime-v1',`${process.platform}-${process.arch}-node${process.versions.node.split('.')[0]}`);
    if (!plan.shellCommand) for(const name of ['nx','nx-workspace','node'])cacheDirectory(path.join(runtimeCache,name));
    const resultFile=path.join(path.dirname(plan.receiptPath),'command-result.json');
    const environment={...inherited,...plan.nativeEnvironment,...compilerEnvironment, AGLIT_PIPELINE_RUN_ID:plan.runId,
      AGLIT_PIPELINE_SOURCE_COMMIT:plan.sourceCommit, AGLIT_PIPELINE_CONFIG_REVISION:plan.configRevision,
      AGLIT_PIPELINE_CACHE_DIRECTORY:plan.cacheDirectory,AGLIT_PIPELINE_RESULT_FILE:resultFile,AGLIT_PIPELINE_PENDING_RESULT_VERSION:'1',
      ...(plan.shellCommand?{}:{NX_DAEMON:'false',npm_config_store_dir:path.join(plan.cacheDirectory,'pnpm-store'),
        NX_CACHE_DIRECTORY:path.join(runtimeCache,'nx'),NX_WORKSPACE_DATA_DIRECTORY:path.join(runtimeCache,'nx-workspace'),
        NODE_COMPILE_CACHE:path.join(runtimeCache,'node'),NX_SKIP_NX_CACHE:'false'})};
    if(plan.cliAcceptanceControlPath!==undefined){
      if(!(['deploy','deploy:verify-production'].includes(plan.script)&&path.relative(plan.buildDirectory,plan.cwd).split(path.sep).join('/')==='packages/cli'||['deploy:staging','deploy:staging-check','deploy:staging-verify'].includes(plan.script)&&['packages/desktop-app','packages/cli'].includes(path.relative(plan.buildDirectory,plan.cwd).split(path.sep).join('/')))||typeof plan.cliAcceptanceControlPath!=='string'||!path.isAbsolute(plan.cliAcceptanceControlPath)||path.basename(plan.cliAcceptanceControlPath)!=='sdk-ipc.json'||path.basename(path.dirname(plan.cliAcceptanceControlPath))!=='ipc')throw Error('Invalid original CLI acceptance SDK context');
      environment.AGLIT_SDK_IPC_CONFIG_PATH=plan.cliAcceptanceControlPath;
    }
    let flush,progress;
    const logger=commandLog({environment,onChange:()=>{
      if(!flush){flush=setTimeout(()=>{flush=undefined;atomic(plan.logPath,logger.snapshot());},250);flush.unref();}
    }});
    function finish(status,extra={}){
      clearInterval(progress);logger.finish(status!=='interrupted');clearTimeout(flush);
      const log=logger.snapshot();
      atomic(plan.logPath,log);
      if(status==='failed'&&extra.error){
        const hint=log.chunks.slice(-40).flatMap(chunk=>chunk.text.split(/\r?\n/)).reverse()
          .map(line=>line.trim())
          .find(line=>/\b(?:fatal:|error(?:\[[^\]]+\])?:|failed to)\s/i.test(line)&&!/\bredacted\b/i.test(line));
        if(hint)extra.error=`${extra.error} ${hint.slice(0,240)}`;
      }
      if(status==='succeeded'||status==='failed'){try{const state=readCommandState(resultFile,environment);if(state){extra.result=state.result;if(status==='succeeded'&&extra.exitCode===0&&state.pending){status='waiting';extra.executionStarted=true;extra.error='Waiting for external progress';}}}catch{extra.resultUnavailable=true;if(status==='succeeded'){status='failed';extra.error='Command result could not be validated';}}}
      atomic(plan.receiptPath,{...receipt,...extra,status,closureConfirmed:status!=='interrupted',completedAt:new Date().toISOString()});
    }
    progress=setInterval(()=>{try{const state=readCommandState(resultFile,environment);if(state)atomic(plan.receiptPath,{...receipt,result:state.result});}catch{/* Writers publish messages atomically; an incomplete update never changes execution state. */}},2000);progress.unref();
    try {
      let executable,args,windowsVerbatimArguments=false;
      if (plan.shellCommand) {
        const windows=process.platform==='win32';
        executable=windows?path.join(environment.SystemRoot||'C:\\Windows','System32','cmd.exe'):'/bin/sh';
        args=windows?['/d','/s','/c','"'+plan.shellCommand+'"']:['-c',plan.shellCommand];
        windowsVerbatimArguments=windows;
      } else {
        const manager=nativePackageManager('pnpm',{env:environment});
        executable=manager.executable;
        args=[...manager.args,'--dir',plan.cwd,'run',plan.script];
      }
      const config=storage.configuration(plan.buildDirectory,plan.nativeEnvironment?.AGLIT_PACKAGE_CD_STATE_DIRECTORY||plan.stateDirectory);
      commandAdmissionStarted=true;
      const outcome=await storage.run(executable,args,
        {cwd:plan.cwd,env:environment,stdio:'inherit',shell:false,windowsHide:true,windowsVerbatimArguments},config,undefined,
        (name,data)=>logger.feed(name,data),true,()=>{
          receipt.executionStarted=true;
          atomic(plan.receiptPath,receipt);
        });
      finish('succeeded',{exitCode:outcome.exitCode});
    } catch(error) {
      const status=error.capacityReason&&error.packageCommandStarted===false?'waiting':!commandAdmissionStarted||error.packageCommandStarted===false||error.packageCommandClosed===true?'failed':'interrupted';
      const exitCode=Number.isInteger(error.packageCommandExitCode)?error.packageCommandExitCode:undefined;
      finish(status,{...(status==='waiting'?{executionStarted:false}:{}),...(exitCode===undefined?{}:{exitCode}),
        ...(error.capacityReason?{capacityReason:error.capacityReason}:{}),
        error:status==='waiting'?'Native disk admission is waiting':status==='interrupted'
          ?'Native command closure is unconfirmed; inspect before retry'
          :`Pipeline command failed${exitCode===undefined?'':` with exit code ${exitCode}`}. Open the execution log for details.`});
    }
  } catch {
    // Configuration and cache checks happen before any child admission. Persist
    // that failure rather than leaving a running receipt after an early exit.
    atomic(plan.receiptPath,{...receipt,status:commandAdmissionStarted?'interrupted':'failed',
      closureConfirmed:!commandAdmissionStarted,executionStarted:commandAdmissionStarted,
      completedAt:new Date().toISOString(),error:commandAdmissionStarted?
        'Command receipt failed after package admission; inspect original custody':
        'Command preflight failed before package command admission'});
    process.exitCode=1;
  }
}
if (require.main === module) supervise(process.argv[2]).catch(()=>{process.exitCode=1;});
module.exports = {supervise};
