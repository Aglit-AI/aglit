'use strict';
// A detached supervisor preserves real outcomes across API controller restarts.
// It shares the native runner's disk admission and credential-safe command log.
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const {nativePackageManager} = require('../../../scripts/deploy/native-package-manager.cjs');
const storage = require('../scripts/package-cd-storage.cjs');
const {commandLog} = require('../scripts/package-cd-command-log.cjs');
function atomic(file, value) {
  const temporary = file + '.' + crypto.randomUUID() + '.tmp';
  fs.writeFileSync(temporary, JSON.stringify(value), {mode:0o600});
  fs.renameSync(temporary, file);
}
async function supervise(file) {
  const plan = JSON.parse(fs.readFileSync(file, 'utf8'));
  if (!/^[a-z0-9][a-z0-9:-]{0,127}$/.test(plan.script) || !path.isAbsolute(plan.cwd) || !path.isAbsolute(plan.logPath) ||
    !path.isAbsolute(plan.buildDirectory) || !(plan.cwd===plan.buildDirectory||plan.cwd.startsWith(plan.buildDirectory+path.sep))) throw Error('Invalid admitted command');
  const receipt = {token:plan.token, supervisorPid:process.pid, startedAt:new Date().toISOString(), status:'running'};
  atomic(plan.receiptPath, receipt);
  const inherited={...process.env};
  for(const key of ['AGLIT_PACKAGE_CD_SOURCE_COMMIT','AGLIT_PACKAGE_CD_STATE_DIRECTORY','AGLIT_PACKAGE_CD_NATIVE_BUILD_INPUT'])delete inherited[key];
  const environment={...inherited,...plan.nativeEnvironment, AGLIT_PIPELINE_RUN_ID:plan.runId,
    AGLIT_PIPELINE_SOURCE_COMMIT:plan.sourceCommit, AGLIT_PIPELINE_CONFIG_REVISION:plan.configRevision,
    AGLIT_PIPELINE_CACHE_DIRECTORY:plan.cacheDirectory, NX_DAEMON:'false',
    npm_config_store_dir:path.join(plan.cacheDirectory,'pnpm-store')};
  let flush;
  const logger=commandLog({environment,onChange:()=>{
    if(!flush){flush=setTimeout(()=>{flush=undefined;atomic(plan.logPath,logger.snapshot());},250);flush.unref();}
  }});
  function finish(status,extra={}){
    logger.finish(status!=='interrupted');clearTimeout(flush);
    atomic(plan.logPath,logger.snapshot());
    atomic(plan.receiptPath,{...receipt,...extra,status,completedAt:new Date().toISOString()});
  }
  try {
    const manager=nativePackageManager('pnpm');
    const config=storage.configuration(plan.buildDirectory,plan.nativeEnvironment?.AGLIT_PACKAGE_CD_STATE_DIRECTORY||plan.stateDirectory);
    const outcome=await storage.run(manager.executable,[...manager.args,'--dir',plan.cwd,'run',plan.script],
      {cwd:plan.cwd,env:environment,stdio:'inherit',shell:false,windowsHide:true},config,undefined,
      (name,data)=>logger.feed(name,data));
    finish('succeeded',{exitCode:outcome.exitCode});
  } catch(error) {
    const status=error.capacityReason&&error.packageCommandStarted===false?'waiting':error.packageCommandClosed===true?'failed':'interrupted';
    finish(status,{...(Number.isInteger(error.packageCommandExitCode)?{exitCode:error.packageCommandExitCode}:{}),
      ...(error.capacityReason?{capacityReason:error.capacityReason}:{}),
      // Error output is deliberately generic; stdout/stderr go through the
      // established redaction boundary before they become visible logs.
      error:status==='waiting'?'Native disk admission is waiting':status==='interrupted'?'Native command closure is unconfirmed; inspect before retry':'Package command failed'});
  }
}
if (require.main === module) supervise(process.argv[2]).catch(()=>{process.exitCode=1;});
module.exports = {supervise};
