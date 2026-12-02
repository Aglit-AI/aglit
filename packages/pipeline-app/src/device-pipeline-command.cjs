'use strict';
const {resolveCommandContext}=require('./device-pipeline-execution-context.cjs');
// A detached supervisor preserves real outcomes across API controller restarts.
// It shares the native runner's disk admission and credential-safe command log.
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const {nativePackageManager} = require('../../../scripts/deploy/native-package-manager.cjs');
const storage = require('../scripts/package-cd-storage.cjs');
const androidIntermediates = require('../../../scripts/deploy/android-pipeline-intermediates.cjs');
const {commandLog} = require('../scripts/package-cd-command-log.cjs');
const {readCommandState}=require('./device-pipeline-result.cjs');
const {nativeProcessIdentity}=require('../scripts/package-cd-dispatcher.cjs');
const {publicationBindingVariable,publicationBindingFromEnvironment}=require('../../../scripts/deploy/pipeline-release-snapshot-binding.cjs');
function atomic(file, value) {
  const temporary = file + '.' + crypto.randomUUID() + '.tmp';
  fs.writeFileSync(temporary, JSON.stringify(value), {mode:0o600});
  fs.renameSync(temporary, file);
}
// A cancelled run stops these steps (POSIX only for now): the origin or the
// runner writes CANCEL_FILE beside the receipt. Publication, upload and shell
// steps always run to completion; Windows tree closure is not yet proven here.
const STOPPABLE_SCRIPTS = new Set(['build', 'build:production']);
const CANCEL_FILE = 'cancel-request.json';
async function supervise(file) {
  const plan = JSON.parse(fs.readFileSync(file, 'utf8'));
  if (!/^[a-z0-9][a-z0-9:-]{0,127}$/.test(plan.script) || !path.isAbsolute(plan.cwd) || !path.isAbsolute(plan.logPath) ||
    !path.isAbsolute(plan.buildDirectory) || !(plan.cwd===plan.buildDirectory||plan.cwd.startsWith(plan.buildDirectory+path.sep))) throw Error('Invalid admitted command');
  if (plan.shellCommand !== undefined && (plan.script !== 'exec' || typeof plan.shellCommand !== 'string' ||
      !plan.shellCommand.trim() || plan.shellCommand.length > 4096 || /[\x00-\x1f\x7f]/.test(plan.shellCommand))) throw Error('Invalid admitted shell command');
  const receipt = {token:plan.token, supervisorPid:process.pid, supervisorIdentity:nativeProcessIdentity(), startedAt:new Date().toISOString(), status:'running'};
  atomic(plan.receiptPath, receipt);
  let commandAdmissionStarted=false;
  let workspace, workspaceIdentity;
  function releaseWorkspace(){
    if(!workspaceIdentity)return;
    try{
      const current=fs.lstatSync(workspace);
      if(!current.isDirectory()||current.isSymbolicLink()||current.dev!==workspaceIdentity.dev||
        current.ino!==workspaceIdentity.ino||fs.realpathSync(workspace)!==workspace)return 'retained';
      fs.rmSync(workspace,{recursive:true});
      return 'released';
    }catch(error){return error.code==='ENOENT'?'released':'retained';}
  }
  try {
    // Publication acceptance requires a real supervisor occurrence before any child runs.
    if (plan.cliAcceptanceControlPath !== undefined && !receipt.supervisorIdentity.birth)
      throw Error('Original native CLI supervisor occurrence unavailable');
    const context = resolveCommandContext(plan.commandContext, plan.nativeEnvironment);
    const inherited = {...context.environment};
    delete inherited.ELECTRON_RUN_AS_NODE;
    // POSIX package scripts resolve Node through PATH even when the supervisor
    // itself was launched with the verified standalone executable.
    if (process.platform !== 'win32') {
      inherited.PATH = [path.dirname(context.executable), inherited.PATH].filter(Boolean).join(path.delimiter);
    }
    for(const key of ['AGLIT_PACKAGE_CD_SOURCE_COMMIT','AGLIT_PACKAGE_CD_STATE_DIRECTORY','AGLIT_PACKAGE_CD_NATIVE_BUILD_INPUT','AGLIT_DEPLOY_CONFIG_ROOT','AGLIT_PIPELINE_RUNNER_CONFIG','AGLIT_PIPELINE_DESKTOP_RELEASE_SNAPSHOT'])delete inherited[key];
    const resultFile=path.join(path.dirname(plan.receiptPath),'command-result.json');
    // The attempt owns scratch only. Package outputs, receipts and the reusable
    // source remain under their existing build and publication owners.
    workspace=fs.mkdtempSync(path.join(fs.realpathSync(path.dirname(plan.receiptPath)),'tmp-'));
    workspaceIdentity=fs.lstatSync(workspace);
    for(const key of Object.keys(inherited))if(/^(TMPDIR|TEMP|TMP)$/i.test(key))delete inherited[key];
    const environment={...inherited,...plan.nativeEnvironment, AGLIT_PIPELINE_RUN_ID:plan.runId,
      AGLIT_PIPELINE_SOURCE_COMMIT:plan.sourceCommit, AGLIT_PIPELINE_CONFIG_REVISION:plan.configRevision,
      AGLIT_PIPELINE_CACHE_DIRECTORY:plan.cacheDirectory,AGLIT_PIPELINE_RESULT_FILE:resultFile,AGLIT_PIPELINE_PENDING_RESULT_VERSION:'1',
      ...(plan.desktopBuildSnapshot===true?{AGLIT_PIPELINE_DESKTOP_RELEASE_SNAPSHOT:'1'}:{}),TMPDIR:workspace,TMP:workspace,TEMP:workspace};
    for(const key of Object.keys(environment))if(key.toUpperCase()===publicationBindingVariable)delete environment[key];
    if(plan.desktopPublicationBinding!==undefined){
      const commandPackage=path.relative(plan.buildDirectory,plan.cwd).split(path.sep).join('/');
      if(process.platform!=='darwin'||plan.desktopBuildSnapshot===true||plan.shellCommand||commandPackage!=='packages/desktop-app'||
        !['deploy:staging','deploy:staging-verify'].includes(plan.script))throw Error('Invalid isolated Desktop publication command');
      environment[publicationBindingVariable]=plan.desktopPublicationBinding;
      publicationBindingFromEnvironment(environment,plan.buildDirectory,'mac');
    }
    if(plan.cliAcceptanceControlPath!==undefined){
      const commandPackage=path.relative(plan.buildDirectory,plan.cwd).split(path.sep).join('/');
      if(!(['deploy','deploy:verify-production'].includes(plan.script)&&commandPackage==='packages/cli'||require('./pipeline-cli-origin-acceptance.cjs').isPublicationCommand(commandPackage,plan.script))||typeof plan.cliAcceptanceControlPath!=='string'||!path.isAbsolute(plan.cliAcceptanceControlPath)||path.basename(plan.cliAcceptanceControlPath)!=='sdk-ipc.json'||path.basename(path.dirname(plan.cliAcceptanceControlPath))!=='ipc')throw Error('Invalid original CLI acceptance SDK context');
      environment.AGLIT_SDK_IPC_CONFIG_PATH=plan.cliAcceptanceControlPath;
    }
    const androidCustody = androidIntermediates.begin(plan, environment);
    let flush,progress,requestCancel,cancelled=false,cancelWatch;
    const logger=commandLog({environment,onChange:()=>{
      if(!flush){flush=setTimeout(()=>{flush=undefined;atomic(plan.logPath,logger.snapshot());},250);flush.unref();}
    }});
    function finish(status,extra={}){
      clearInterval(progress);clearInterval(cancelWatch);logger.finish(status!=='interrupted');clearTimeout(flush);
      const log=logger.snapshot();
      atomic(plan.logPath,log);
      if(status==='failed'&&extra.error){
        const hint=log.chunks.slice(-40).flatMap(chunk=>chunk.text.split(/\r?\n/)).reverse()
          .map(line=>line.trim())
          .find(line=>/\b(?:fatal:|error(?:\[[^\]]+\])?:|failed to)\s/i.test(line)&&!/\bredacted\b/i.test(line));
        if(hint)extra.error=`${extra.error} ${hint.slice(0,240)}`;
      }
      if(status==='succeeded'||status==='failed'){try{const state=readCommandState(resultFile,environment);if(state){extra.result=state.result;if(status==='succeeded'&&extra.exitCode===0&&state.pending){status='waiting';extra.executionStarted=true;extra.error='Waiting for external progress';}}}catch{extra.resultUnavailable=true;if(status==='succeeded'){status='failed';extra.error='Command result could not be validated';}}}
      const workspaceRelease=status==='interrupted'?'retained':releaseWorkspace();
      atomic(plan.receiptPath,{...receipt,...extra,status,workspaceRelease,closureConfirmed:status!=='interrupted',completedAt:new Date().toISOString()});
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
      const stoppable=process.platform!=='win32'&&!plan.shellCommand&&STOPPABLE_SCRIPTS.has(plan.script)&&plan.cliAcceptanceControlPath===undefined;
      if(stoppable){
        const cancelFile=path.join(path.dirname(plan.receiptPath),CANCEL_FILE);
        cancelWatch=setInterval(()=>{
          if(!cancelled&&requestCancel&&fs.existsSync(cancelFile))cancelled=requestCancel('Pipeline run cancelled; stopping this build')===true;
        },2000);cancelWatch.unref();
      }
      commandAdmissionStarted=true;
      const outcome=await storage.run(executable,args,
        {cwd:plan.cwd,env:environment,stdio:'inherit',shell:false,windowsHide:true,windowsVerbatimArguments},config,undefined,
        (name,data)=>logger.feed(name,data),true,()=>{
          receipt.executionStarted=true;
          atomic(plan.receiptPath,receipt);
        },stoppable?{bind:trigger=>{requestCancel=trigger;}}:undefined);
      finish('succeeded',{exitCode:outcome.exitCode});
    } catch(error) {
      // A validated terminal heavy-lease waiting frame (exit 1/75, nothing after it)
      // proves the package refused disk admission before any heavy work: wait and
      // re-admit instead of recording a failure that consumes automatic retries.
      const capacityRefusal=error.capacityFrame===true&&error.packageCommandClosed===true&&error.nativeClosureUnconfirmed!==true;
      let status=error.capacityReason&&(error.packageCommandStarted===false||capacityRefusal)?'waiting':!commandAdmissionStarted||error.packageCommandStarted===false||error.packageCommandClosed===true?'failed':'interrupted';
      if (androidCustody && error.capacityReason === 'guest-reserve' &&
          error.packageCommandStarted === true && error.packageCommandClosed === true) {
        let disposition = 'unconfirmed';
        try { disposition = androidCustody.reclaimAfterReserve(); } catch { /* Unknown custody retains the lane. */ }
        if (disposition === 'unconfirmed') status = 'interrupted';
        logger.feed('stderr', Buffer.from('Android compiler intermediates after guest-reserve: ' + disposition + '\n'));
      }
      if (status==='waiting'&&error.capacityReason==='low-space') {
        // Reclaim retention-bounded device outputs once before waiting, so the
        // capacity wait can clear on re-admission instead of never changing.
        try {
          require('./device-storage-reclaim.cjs').reclaimForCapacityWait({sourceRoots:[plan.buildDirectory],
            log:line=>logger.feed('stderr',Buffer.from('Device storage reclaim before capacity wait: '+line+'\n'))});
        } catch { /* The collector is best effort; the wait and re-admission still apply. */ }
      }
      const exitCode=Number.isInteger(error.packageCommandExitCode)?error.packageCommandExitCode:undefined;
      // Record a signal separately from the numeric status. A signaled child has no exit code.
      const exitSignal=typeof error.packageCommandSignal==='string'?error.packageCommandSignal:null;
      finish(status,{...(status==='waiting'?{executionStarted:false}:{}),...(exitCode===undefined?{exitSignal}:{exitCode}),
        ...(error.capacityReason?{capacityReason:error.capacityReason}:{}),
        error:status==='waiting'?'Native disk admission is waiting':status==='interrupted'
          ?'Native command closure is unconfirmed; inspect before retry'
          :cancelled?'Cancelled: the run was cancelled, so this build was stopped and its processes closed.'
          :`Pipeline command failed${exitCode===undefined?'':` with exit code ${exitCode}`}. Open the execution log for details.`});
    }
  } catch {
    // Configuration and cache checks happen before any child admission. Persist
    // that failure rather than leaving a running receipt after an early exit.
    atomic(plan.receiptPath,{...receipt,status:commandAdmissionStarted?'interrupted':'failed',
      workspaceRelease:commandAdmissionStarted?'retained':releaseWorkspace(),
      closureConfirmed:!commandAdmissionStarted,executionStarted:commandAdmissionStarted,
      completedAt:new Date().toISOString(),error:commandAdmissionStarted?
        'Command receipt failed after package admission; inspect original custody':
        'Command preflight failed before package command admission'});
    process.exitCode=1;
  }
}
if (require.main === module) supervise(process.argv[2]).catch(()=>{process.exitCode=1;});
module.exports = {supervise};
