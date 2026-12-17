#!/usr/bin/env node
'use strict';
// Earlier npm-free installs wrote an `aglit` shim that preferred the physical
// Production launcher whenever its file existed, even after that installation's
// CLI and runtime were removed, so `aglit` failed instead of reaching this mini
// computer. The Desktop runs this entry for status checks, so repair it here.
try { require('../src/runtime-download.cjs').refreshBootstrapShims(); }
catch (error) { process.stderr.write('Aglit command shim was not refreshed: ' + error.message + '\n'); }
// Enrolled guest entry. Account and team commands use the same parser and
// original VM profile as the installed CLI, while lifecycle commands keep their own contract.
if (['init', 'access', 'teams', 'browser', 'devices', '--help', '-h'].includes(process.argv[2])) {
  process.env.AGLIT_CLI_MINI_COMPUTER = '1';
  require('./aglit.cjs').run();
  return;
}
const {parseArgs} = require('node:util');
const {values,positionals} = parseArgs({options:{json:{type:'boolean'},transport:{type:'boolean'},channel:{type:'string'},'accept-unsigned-windows':{type:'boolean'},check:{type:'boolean'}},allowPositionals:true,strict:true});
const [command, action] = positionals;
if (!['install','start','run','status','update','updates'].includes(command) || positionals.length !== (command === 'updates' ? 2 : 1) ||
    command === 'updates' && !['on','off','status'].includes(action) ||
    values.channel !== undefined && !['latest','staging'].includes(values.channel) ||
    values.check && command !== 'update' || values.transport && command !== 'status' || values['accept-unsigned-windows'] && !['install','run'].includes(command))
  throw Error('Use the native mini computer install, start, run, status, update or updates command');
process.env.AGLIT_CLI_MINI_COMPUTER = '1';
if (!['start','run'].includes(command)) require('./aglit.cjs').run();
else {
  if (command === 'start' && (values.channel !== undefined || values.check || values['accept-unsigned-windows'])) throw Error('Mini computer start accepts only --json');
  const installation = require('../src/installation.cjs'), updates = require('../src/updates.cjs');
  const {control} = require('../src/control.cjs');
  const path = require('node:path');
  const fs = require('node:fs'),crypto=require('node:crypto');
  const stateFile=path.join(installation.miniComputer.parent,'cli-bootstrap-state.json');
  const saveState=(state,fields={})=>{
    const file=stateFile+'.'+crypto.randomUUID();
    fs.writeFileSync(file,JSON.stringify({kind:'aglit-mini-computer-cli-state-v1',ownerSha256:installation.miniComputer.ownerSha256,state,updatedAt:Date.now(),...fields})+'\n',{flag:'wx',mode:0o600});
    fs.renameSync(file,stateFile);
  };
  (async()=>{
    // A CLI installation took over this computer; starting here would only fail its identity check.
    const superseding = require('../src/superseded-mini-computer.cjs').supersedingInstallation();
    if (superseding) {
      saveState('failed',{reason:'superseded-by-cli'});
      process.stderr.write('This mini computer was superseded by the Aglit installation in '+superseding.root+'; it was not started\n');
      return;
    }
    const delegated = updates.delegate(__filename);
    if (delegated !== null) { process.exitCode = delegated; return; }
    saveState('installing');
    const installed = command === 'run' ? await installation.install(values.channel ?? 'latest',values['accept-unsigned-windows'] === true) : installation.readInstallation();
    const current = updates.delegate(__filename);
    if (current !== null) { process.exitCode=current;return; }
    const recovery=await updates.recoverActivation();
    if(recovery.updating)throw Error('A paired update is still active; retry after its native handoff');
    saveState('starting');
    const config = path.join(installation.profile,'ipc/sdk-ipc.json');
    let status;
    try { status = await control(config,'status'); } catch { /* Start only this verified installation below. */ }
    if (!status?.running) {
      // A running runtime of this installation is still starting; wait for it
      // rather than reporting it as a legacy Desktop or launching a second one.
      if (!require('../src/mini-computer-installation.cjs').assertNoLegacyRuntime(installation.miniComputer)) installation.start();
      const deadline = Date.now()+120000;
      do {
        await new Promise(resolve=>setTimeout(resolve,1000));
        try { status = await control(config,'status'); if (status?.running) break; } catch { /* Original native socket is not ready yet. */ }
      } while (Date.now()<deadline);
    }
    if (!status?.running || status.miniComputerOwnerSha256 !== installation.miniComputer.ownerSha256 || status.version !== installed.version)
      throw Error('The original mini computer CLI runtime is not ready; its profile was preserved');
    updates.initialize(); updates.ensureWorker(status.pid);
    saveState('ready',{pid:status.pid,version:status.version,sourceCommit:status.sourceCommit,bootstrapVersion:status.bootstrapVersion});
    process.stdout.write(JSON.stringify({...status,profile:installation.profile})+'\n');
    if (command === 'run') {
      let unavailableSince = 0;
      for (;;) {
        await new Promise(resolve=>setTimeout(resolve,5000));
        try {
          const current = await control(config,'status'), selected = installation.readInstallation();
          if (!current?.running || current.miniComputerOwnerSha256 !== installation.miniComputer.ownerSha256 || current.version !== selected.version)
            throw Error('Mini computer runtime continuity changed');
          unavailableSince = 0;
        } catch {
          unavailableSince ||= Date.now();
          // A paired update may briefly retire its old process. Keep the native
          // startup owner alive across that bounded handoff, without a second app.
          if (Date.now()-unavailableSince > 120000) throw Error('Mini computer runtime stopped; native startup may retry');
        }
      }
    }
  })().catch(error=>{
    try{saveState('failed',{reason:/existing Desktop/.test(error.message)?'legacy-desktop-active':/does not support/.test(error.message)?'desktop-compatibility-unavailable':'cli-bootstrap-failed'});}catch{/* Original native task retains its failure result. */}
    process.stderr.write(error.message+'\n');process.exitCode=1;
  });
}
