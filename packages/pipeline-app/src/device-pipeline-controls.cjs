'use strict';
const requestId = value => typeof value === 'string' && /^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/.test(value);
const conflict = message => Object.assign(Error(message), {code:'PIPELINE_CONFLICT'});
const {promotionNodes,isRunPromoted,assertPromotionEligible}=require('./pipeline-promotion.cjs');
const {openRunIds,isOpenRun,openRun,closeRun}=require('./pipeline-open-runs.cjs');
const unavailableRuntimeReasons = new Set(
  ['CHANNEL_UNAVAILABLE', 'QUALIFICATION_UNAVAILABLE'].map(reason => `NPM_RUNTIME_${reason}`)
);

function isClosedStagingReadiness(run, node, command) {
  const platform = node.key === 'staging-mac/ready' ? 'mac' : node.key === 'staging-windows/ready' ? 'win' : null;
  if (run.packagePath !== 'packages/cli' || !platform ||
      node.command !== 'deploy:staging-check' || command.attempts.at(-1)?.status !== 'pending') return false;
  let barrier;
  try { barrier = JSON.parse(command.waitReason); } catch { return false; }
  const failures = barrier?.runtimeFailures;
  return barrier?.kind === 'aglit-staging-runtime-barrier-v1' && barrier.sourceCommit === run.sourceCommit &&
    Array.isArray(failures) && failures.length === 1 && failures[0]?.platform === platform &&
    failures[0].environment === 'staging' &&
    unavailableRuntimeReasons.has(failures[0].reason);
}

// Unavailable, never-admitted branches must not hold completed branches forever.
// Approved production, active repairs, retries and uncertain owners stay held.
function isIdleUnavailableRun(run, gates = {}, currentNodes = []) {
  if (run.imported || run.historicalOnly) return false;
  if (run.nodes.some(node=>isRunPromoted(run,node.key))) return false;
  const pending = run.commands.filter(command => command.status === 'pending');
  if (!pending.length) return false;
  const commands = new Map(run.commands.map(command => [command.id,command]));
  const closedReadiness = new Set(run.nodes.filter(node => {
    const command = commands.get(node.key);
    return command?.status === 'pending' && isClosedStagingReadiness(run, node, command);
  }).map(node => node.key));
  if (run.commands.some(command =>
    !['pending','skipped','failed','interrupted','succeeded'].includes(command.status) ||
    command.retryAt || (command.capacityRetryAt && !closedReadiness.has(command.id)) ||
    command.resourceRepair || require('./pipeline-automatic-repair.cjs').isRepairActive(command.repair) ||
    command.attempts.some(attempt => attempt.closureConfirmed !== true))) return false;
  if (pending.some(command => command.attempts.length && !closedReadiness.has(command.id))) return false;
  const approvalNodes = new Map([...run.nodes,...currentNodes].filter(node => node.manualApproval === true).map(node => [node.key,node]));
  if ([...approvalNodes.values()].some(node => {
    const command = commands.get(node.key);
    return command && ((gates[node.key] ?? node.enabledByDefault) !== false || command.attempts.length || command.status === 'succeeded');
  })) return false;
  const unavailable = new Set(run.nodes.filter(node => {

    const command = commands.get(node.key);
    return command?.status === 'pending' && ((gates[node.key] ?? node.enabledByDefault) === false ||
      (closedReadiness.has(node.key) || command.admissionNotStarted === true || command.waitReason === 'Required native runner unavailable') &&
      node.needs.every(key => commands.get(key)?.status === 'succeeded'));
  }).map(node => node.key));
  let changed = true;
  while (changed) {
    changed = false;
    for (const node of run.nodes) if (commands.get(node.key)?.status === 'pending' && (gates[node.key] ?? node.enabledByDefault) !== false && !unavailable.has(node.key) &&
      node.needs.some(key => unavailable.has(key)) &&
      node.needs.every(key => unavailable.has(key) || commands.get(key)?.status === 'succeeded')) {
      unavailable.add(node.key); changed = true;
    }
  }
  return pending.every(command => unavailable.has(command.id));
}
// A newer source may replace a fully staged candidate that was never approved.
// Never retire an admitted production attempt or any unresolved native owner.
function isIdleApprovalRun(run, gates = {}) {
  if (run.nodes.some(node=>isRunPromoted(run,node.key))) return false;
  if(run.imported||run.historicalOnly||run.commands.some(command=>
    !['pending','succeeded'].includes(command.status)||command.retryAt||command.capacityRetryAt||
    command.resourceRepair||require('./pipeline-automatic-repair.cjs').isRepairActive(command.repair)||
    command.attempts.some(attempt=>attempt.closureConfirmed!==true)||
    command.status==='pending'&&command.attempts.length))return false;
  const commands=new Map(run.commands.map(command=>[command.id,command]));
  // Once any production boundary is approved, retain that exact candidate,
  // even while a later approval is still pending (for example Store publish).
  if(run.nodes.some(node=>node.manualApproval===true&&
    ((gates[node.key]??node.enabledByDefault)!==false||
      commands.get(node.key)?.status!=='pending'||commands.get(node.key)?.attempts.length)))return false;
  const held=new Set(run.nodes.filter(node=>node.manualApproval===true&&
    commands.get(node.key)?.status==='pending'&&(gates[node.key]??node.enabledByDefault)===false).map(node=>node.key));
  let changed=true;
  while(changed){changed=false;for(const node of run.nodes)if(!held.has(node.key)&&
    commands.get(node.key)?.status==='pending'&&node.needs.some(key=>held.has(key))&&
    node.needs.every(key=>held.has(key)||commands.get(key)?.status==='succeeded')){held.add(node.key);changed=true;}}
  const pending=run.commands.filter(command=>command.status==='pending');
  return pending.length>0&&pending.every(command=>held.has(command.id));
}

// Automatic queueing (newer pushed source) never drops a started run's own
// branch: it finishes through Staging. A newer source may replace an idle
// unavailable run only when every unavailable pending step sits on a branch
// that never started while another branch already did its work (for example
// Host or Mobile with an offline Windows/iOS runner). A run with no started
// work at all waits for its runner. Closed approvals and paused stages yield.
function isIdleUnstartedBranchRun(run, gates = {}, currentNodes = []) {
  if (!isIdleUnavailableRun(run, gates, currentNodes)) return false;
  const commands = new Map(run.commands.map(command => [command.id, command]));
  const started = new Set(run.nodes.filter(node => commands.get(node.key)?.attempts.length).map(node => node.branch || ''));
  if (!started.size) return false;
  // Closed production approvals and operator-paused stages hold their own
  // successors; neither blocks the next run's automatic stages.
  const held = new Set(run.nodes.filter(node => commands.get(node.key)?.status === 'pending' &&
    (gates[node.key] ?? node.enabledByDefault) === false).map(node => node.key));
  let changed = true;
  while (changed) { changed = false; for (const node of run.nodes) if (!held.has(node.key) &&
    commands.get(node.key)?.status === 'pending' && node.needs.some(key => held.has(key)) &&
    node.needs.every(key => held.has(key) || commands.get(key)?.status === 'succeeded')) { held.add(node.key); changed = true; } }
  return run.nodes.every(node => commands.get(node.key)?.status !== 'pending' || held.has(node.key) || !started.has(node.branch || ''));
}
function shouldReplaceFailedRun(run) {
  if (run.imported || run.historicalOnly || run.cancelRequestedAt) return false;
  // Promotion belongs to this candidate. Its enabled gate or prior approval
  // cannot hold newer source after failure. The service still drains every
  // original native owner before releasing the reusable build lane.
  return run.commands.some(command => ['failed', 'interrupted'].includes(command.status) &&
    command.attempts.at(-1)?.closureConfirmed === true);
}
// Explicitly replacing the old, unbound Windows transport must not discard its
// unknown receipt or a QA task. Retain both and give the new candidate a separate
// compiler source namespace. No uncertain publication is eligible for this path.
function canReplaceWindowsRunner(run, gates, currentNodes) {
  if(run.nodes.some(node=>isRunPromoted(run,node.key)))return false;
  if(run.imported||run.historicalOnly||run.packagePath!=='packages/desktop-app'||
    !currentNodes.some(node=>
      node.key==='windows/build'&&node.command==='windows:build'&&node.platform==='darwin'||
      ['windows/staging','windows/staging-windows'].includes(node.key)&&node.command==='deploy:staging'&&node.platform==='win32'))return false;
  const nodes=new Map(run.nodes.map(node=>[node.key,node]));
  const build=nodes.get('windows/build');
  const script=run.scriptDefinitions[build?.command];
  const buildOnly=build?.command==='build'&&script==='node scripts/package-commands.cjs build'||
    build?.command==='build:staging'&&build.platform==='win32'&&script==='node scripts/package-commands.cjs build-staging';
  if(!buildOnly)return false;
  if([...run.nodes,...currentNodes].some(node=>node.manualApproval===true&&
    ((gates[node.key]??node.enabledByDefault)!==false||run.commands.find(command=>command.id===node.key)?.attempts.length)))return false;
  let unboundBuild=false;
  for(const command of run.commands){
    const node=nodes.get(command.id);
    if(command.repair&&require('./pipeline-automatic-repair.cjs').isRepairActive(command.repair))return false;
    for(const attempt of command.attempts){
      if(attempt.closureConfirmed===true)continue;
      if(command.id==='windows/build'&&attempt.kind==='remote'&&!attempt.execution){unboundBuild=true;continue;}
      if(attempt.kind==='agent'&&attempt.task&&node?.acceptance&&node.agent)continue;
      return false;
    }
  }
  return unboundBuild;
}

// Keep the unresolved occurrence in history while allowing a newer source to
// start. Only acceptance and build-only work qualify. Uploads and publication
// always require their original closure receipts.
function canReplaceStagingAdmission(run, gates, currentNodes) {
  if(run.nodes.some(node=>isRunPromoted(run,node.key)))return false;
  if(run.imported||run.historicalOnly)return false;
  const nodeId=run.packagePath==='packages/public-api'?'staging-acceptance':
    run.packagePath==='packages/mobile-app'?'staging-ios/build':null;
  if(!nodeId)return false;
  const matches=node=>node.key===nodeId&&(nodeId==='staging-acceptance'?Boolean(node.agent)&&!node.command:
    node.command==='build:staging:ios'&&node.platform==='darwin'&&!node.agent);
  if(!run.nodes.some(matches)||!currentNodes.some(matches))return false;
  if(nodeId==='staging-ios/build'&&run.scriptDefinitions['build:staging:ios']!=='node scripts/mobile-staging-pipeline.cjs build')return false;
  if([...run.nodes,...currentNodes].some(node=>node.manualApproval===true&&
    ((gates[node.key]??node.enabledByDefault)!==false||run.commands.find(command=>command.id===node.key)?.attempts.length)))return false;
  let unresolved=false;
  for(const command of run.commands){
    if(command.status==='running'||command.retryAt||command.capacityRetryAt||command.resourceRepair||
      require('./pipeline-automatic-repair.cjs').isRepairActive(command.repair))return false;
    for(const attempt of command.attempts){
      if(attempt.closureConfirmed===true)continue;
      if(command.id!==nodeId||attempt.status!=='interrupted'||
        (nodeId==='staging-acceptance'?attempt.kind!=='agent'||attempt.task:attempt.kind!=='remote'||attempt.execution))return false;
      unresolved=true;
    }
  }
  return unresolved;
}
function skipCancelledCommands(run) {
  for (const command of run.commands) {
    if (command.status === 'pending') {
      command.status = 'skipped';
      command.reason = 'Run cancellation requested';
    }
    for (const key of ['retryAt', 'capacityRetryAt', 'waitReason']) delete command[key];
  }
}

function settleCancelledSteps(run) {
  for (const command of run.commands) {
    if (!command.cancelRequestedAt) continue;
    for (const key of ['retryAt', 'capacityRetryAt', 'waitReason']) delete command[key];
    // A newer commit cancels a step only on the belief that its runner has not started it,
    // and a slow runner can keep that belief wrong until the step ends. A step that then
    // succeeds was started: keep its result. Discarding it threw away every Windows build
    // for a day and left Windows computers without a Staging update (Eglit, 2026-12-14).
    const last = command.attempts.at(-1);
    if (command.cancelRequestedBy?.via === 'latest-wins' && !run.cancelRequestedAt &&
        last?.status === 'succeeded' && last.closureConfirmed === true) {
      for (const key of ['cancelRequestedAt', 'cancelRequestedBy', 'reason']) delete command[key];
      command.status = 'succeeded';
      continue;
    }
    if (command.attempts.every(attempt => attempt.closureConfirmed === true) &&
        !require('./pipeline-automatic-repair.cjs').isRepairActive(command.repair)) {
      command.status = 'skipped';
    }
  }
}

function retireIdleRun(run, now, reason) {
  for (const command of run.commands) if (command.status === 'pending') {
    command.status = 'skipped'; command.reason = reason;
    for (const key of ['retryAt','waitReason','capacityRetryAt']) delete command[key];
  }
  run.status = run.commands.some(command => command.status === 'failed') ? 'failed' : 'interrupted';
  run.completedAt = now();
}

// Only the service's serialized mutation boundary calls these controls.
// A retry keeps the frozen run and never replays an attempt without closure.
// Who asked for a cancel. A chat (or its CLI) carries its session id; the
// Console and a terminal outside any chat are the account owner acting directly.
// Older callers pass nothing: recorded as unknown and treated as before.
const PROTECTED_CANCEL='An approved Production step can be cancelled only by the person who approved it or the chat that requested it';
function cancelActor(actor){
  const text=(value,max)=>typeof value==='string'&&value.trim()&&value.length<=max&&!/[\x00-\x1f\x7f]/.test(value)?value.trim():undefined;
  const kind=['agent','person'].includes(actor?.kind)?actor.kind:'unknown';
  const sessionId=kind==='agent'?text(actor.sessionId,128):undefined;
  return {kind:kind==='agent'&&!sessionId?'unknown':kind,...(text(actor?.email,320)?{email:text(actor.email,320)}:{}),
    ...(sessionId?{sessionId}:{}),...(text(actor?.employeeId,128)?{employeeId:text(actor.employeeId,128)}:{}),
    ...(text(actor?.via,32)?{via:text(actor.via,32)}:{}),at:new Date().toISOString()};
}
// An approved Production step (a manual-approval stage this run was promoted
// for, including a deployment's own target) refuses a chat's cancel unless that
// chat requested the approval or deployment. Its approver cancels in person.
function assertCancelAllowed(run,keys,actor){
  if(actor.kind!=='agent')return;
  for(const key of keys){
    const command=run.commands.find(item=>item.id===key),node=run.nodes.find(item=>item.key===key);
    if(!command||!node||['succeeded','skipped'].includes(command.status)||command.cancelRequestedAt)continue;
    if(node.manualApproval!==true||!isRunPromoted(run,key))continue;
    const requester=run.promotions[key].requestedBySession??(run.deployment?.stage===key?run.deployment.requestedBySession:undefined);
    if(requester===undefined||requester!==actor.sessionId)throw conflict(PROTECTED_CANCEL);
  }
}
function createPipelineControls({pipeline,getRunRecord,reconcile,saveRun,save,safePublicPipeline,publicRun,now}) {
  return {
    async promoteRun(id,input) {
      const promotionKeys=Object.keys(input||{}).filter(key=>key!=='requestedBySession').sort().join(',');
      if (!input || promotionKeys!=='environment,expectedRevision,requestId,requestedBy,runId,sourceCommit' ||
          input.requestedBySession!==undefined&&(typeof input.requestedBySession!=='string'||!input.requestedBySession||input.requestedBySession.length>128) ||
          !requestId(input.requestId) || !Number.isSafeInteger(input.expectedRevision) || input.expectedRevision<0 ||
          typeof input.requestedBy!=='string' || !input.requestedBy || !/^[a-f0-9]{40}$/.test(input.sourceCommit))
        throw Error('Invalid pipeline promotion request');
      const value=pipeline(id),run=getRunRecord(id,input.runId);
      const binding={runId:input.runId,sourceCommit:input.sourceCommit,environment:input.environment,expectedRevision:input.expectedRevision};
      const retained=run.promotionReceipts?.find(item=>item.requestId===input.requestId);
      if(retained){
        if(JSON.stringify(retained.binding)!==JSON.stringify(binding))throw conflict('Promotion request identifier already has a different binding');
        return publicRun(run);
      }
      if(!isOpenRun(value,run.id) || run.sourceCommit!==input.sourceCommit || run.imported || run.historicalOnly || run.completedAt || run.cancelRequestedAt)
        throw conflict('Pipeline candidate changed; refresh before promoting');
      const revision=value.gateRevision??0;
      if(revision!==input.expectedRevision || revision===Number.MAX_SAFE_INTEGER)throw conflict('Pipeline progression changed; refresh before promoting');
      await reconcile(run);
      const nodes=promotionNodes(run,input.environment);
      assertPromotionEligible(run,nodes);
      if(nodes.some(node=>isRunPromoted(run,node.key)))throw conflict('This candidate already has a one-time promotion');
      const approvedAt=now();
      run.promotions??={};
      for(const node of nodes)run.promotions[node.key]={runId:run.id,sourceCommit:run.sourceCommit,configRevision:run.configRevision,requestId:input.requestId,requestedBy:input.requestedBy,
        ...(input.requestedBySession?{requestedBySession:input.requestedBySession}:{}),approvedAt};
      run.promotionReceipts=[...(run.promotionReceipts||[]),{requestId:input.requestId,binding,commandIds:nodes.map(node=>node.key),approvedAt}];
      value.gateRevision=revision+1;
      saveRun(run);save();return publicRun(run);
    },
    async requestRun(id,input={}) {
      if (!input || Object.keys(input).some(key=>!['requestedBy','sourceCommit','requestId','expectedRunId'].includes(key))) throw Error('Invalid pipeline run request');
      const value=pipeline(id);
      if (value.status==='configuration-error') throw conflict('Fix the pipeline configuration before requesting a run');
      if (input.requestId!==undefined && !requestId(input.requestId)) throw Error('Invalid pipeline request identifier');
      const sourceCommit=input.sourceCommit??value.sourceCommit;
      const retained=value.controlReceipts?.find(item=>item.requestId===input.requestId);
      if (retained) {
        if (retained.sourceCommit!==sourceCommit || retained.expectedRunId!==input.expectedRunId) throw conflict('Pipeline request identifier already has a different binding');
        return safePublicPipeline(value);
      }
      if (sourceCommit!==value.sourceCommit) throw conflict('Pipeline source changed; refresh before requesting a run');
      if (Object.hasOwn(input,'expectedRunId') && input.expectedRunId!==(value.activeRunId||value.lastRunId||null)) throw conflict('Pipeline run changed; refresh before requesting a run');
      // An explicit replacement may retire an idle failed run. Never infer
      // native closure from a missing process or abandon an executing branch.
      if(value.activeRunId&&input.expectedRunId===value.activeRunId){
        const previous=getRunRecord(id,value.activeRunId);
        await reconcile(previous);
        const failed=previous.commands.some(command=>['failed','interrupted'].includes(command.status));
        const closed=previous.commands.every(command=>['pending','skipped','failed','interrupted','succeeded'].includes(command.status)&&
          command.attempts.every(attempt=>attempt.closureConfirmed===true));
        const retainWindows=sourceCommit!==previous.sourceCommit&&canReplaceWindowsRunner(previous,value.gates,value.nodes);
        if(!previous.cancelRequestedAt&&(failed&&closed||isIdleUnavailableRun(previous,value.gates,value.nodes)||retainWindows)&&!previous.imported&&!previous.historicalOnly){
          if(retainWindows){
            value.retainedRunIds=[...new Set([...(value.retainedRunIds||[]),previous.id])];
            value.sourceCacheEpoch=require('node:crypto').randomUUID();
            previous.retainedOwners=true;
          }
          retireIdleRun(previous,now,'Superseded by requested build');saveRun(previous);
          closeRun(value,previous);
        }
      }
      value.pendingSourceCommit=sourceCommit;value.requestedAt=now();
      if (input.requestId) {
        value.lastRequestId=input.requestId;
        value.controlReceipts=[...(value.controlReceipts||[]),{requestId:input.requestId,sourceCommit,expectedRunId:input.expectedRunId,requestedAt:value.requestedAt}].slice(-16);
      }
      save();return safePublicPipeline(value);
    },
    cancelRun(id, runId, requestedBy) {
      const value = pipeline(id);
      const run = getRunRecord(id, runId);
      if (run.cancelRequestedAt) return publicRun(run);
      if (!isOpenRun(value, runId) || run.imported || run.historicalOnly || run.completedAt)
        throw conflict('The selected run is no longer active. Refresh before cancelling.');
      const actor = cancelActor(requestedBy);
      assertCancelAllowed(run, run.commands.map(item => item.id), actor);
      run.cancelRequestedAt = now();
      run.cancelRequestedBy = actor;
      run.status = 'waiting';
      run.waitReason = 'Cancellation requested; waiting for admitted work to close';
      skipCancelledCommands(run);
      saveRun(run);
      value.status = 'waiting';
      value.waitReason = run.waitReason;
      save();
      return publicRun(run);
    },
    cancelCommand(id, runId, commandId, expectedAttemptId, requestedBy) {
      const value = pipeline(id), run = getRunRecord(id, runId);
      if (!isOpenRun(value, runId) || run.imported || run.historicalOnly || run.completedAt || run.cancelRequestedAt)
        throw conflict('The selected run is no longer active. Refresh before cancelling.');
      const command = run.commands.find(item => item.id === commandId);
      if (!command) throw Error('Pipeline command not found');
      if (command.cancelRequestedAt) return publicRun(run);
      if ((command.attempts.at(-1)?.id ?? null) !== expectedAttemptId ||
          !['pending', 'running', 'failed', 'interrupted'].includes(command.status))
        throw conflict('The selected step changed. Refresh before cancelling.');
      const affected = new Set([commandId]);
      let size;
      do {
        size = affected.size;
        for (const node of run.nodes) {
          if (node.needs.some(key => affected.has(key))) affected.add(node.key);
        }
      } while (affected.size !== size);
      const actor = cancelActor(requestedBy);
      assertCancelAllowed(run, [...affected], actor);
      const requestedAt = now();
      for (const item of run.commands) {
        if (!affected.has(item.id) || ['succeeded', 'skipped'].includes(item.status) || item.cancelRequestedAt) continue;
        item.cancelRequestedAt = requestedAt;
        item.cancelRequestedBy = actor;
        item.reason = item.id === commandId ? 'Step cancellation requested' : 'Dependency cancelled';
      }
      settleCancelledSteps(run);
      saveRun(run);
      return publicRun(run);
    },
    setGate(id,stageId,enabled,expectedRevision) {
      const value=pipeline(id),revision=value.gateRevision??0;
      if(typeof enabled!=='boolean'||!value.nodes.some(node=>node.key===stageId))throw Error('Invalid pipeline stage gate');
      if(!Number.isSafeInteger(revision)||revision<0||revision===Number.MAX_SAFE_INTEGER)throw conflict('Pipeline control revision is unavailable');
      if(expectedRevision!==undefined&&expectedRevision!==revision)throw conflict('Pipeline progression changed; refresh before changing it');
      const node=(value.activeRunId?getRunRecord(id,value.activeRunId).nodes:value.nodes).find(item=>item.key===stageId);
      if(enabled&&(node?.manualApproval===true||value.nodes.find(item=>item.key===stageId)?.manualApproval===true)&&(!value.activeRunId||expectedRevision===undefined))throw conflict('Approve the current candidate with its current progression revision');
      // A global hold revokes only the selected ordinary candidate, not approvals
      // retained by other open runs. Repeating false may intentionally revoke it.
      if(!enabled&&value.activeRunId){const run=getRunRecord(id,value.activeRunId);if(run.promotions?.[stageId]&&!run.deployment){delete run.promotions[stageId];saveRun(run);}}
      value.gates[stageId]=enabled;value.gateRevision=revision+1;save();return safePublicPipeline(value);
    },
    async retryCommand(id,runId,commandId,attemptId,expectedCurrentRunId) {
      const value=pipeline(id),run=getRunRecord(id,runId);
      if(run.imported||run.historicalOnly||run.cancelRequestedAt)throw conflict('Historical and cancelled runs are preserved; start a new build instead');
      const currentRunId=value.activeRunId||value.lastRunId;
      const retained=!isOpenRun(value,runId)&&currentRunId!==runId;
      if(retained){
        // Trusted recovery explicitly acknowledges the latest retained run.
        // Ordinary viewer retries still use the original four-argument contract.
        if(!currentRunId||expectedCurrentRunId===undefined||expectedCurrentRunId!==currentRunId||!value.runIds?.includes(runId)||value.preparationHold)
          throw conflict('Pipeline run changed; refresh before retrying');
        // Open runs no longer exclude each other: reopening a closed run never
        // retires the newer one. Its own work must have confirmed closure.
        const closed=item=>!item.imported&&!item.historicalOnly&&item.commands.every(command=>
          ['pending','skipped','failed','interrupted','succeeded'].includes(command.status)&&
          !command.retryAt&&!command.capacityRetryAt&&command.attempts.every(attempt=>attempt.closureConfirmed===true));
        if(!closed(run))throw conflict('Original retained work must have confirmed closure before retrying');
      }else if(expectedCurrentRunId!==undefined&&expectedCurrentRunId!==currentRunId)
        throw conflict('Pipeline run changed; refresh before retrying');
      await reconcile(run);
      const command=run.commands.find(item=>item.id===commandId),node=run.nodes.find(item=>item.key===commandId),attempt=command?.attempts.at(-1);
      if(!node||!attempt||attempt.id!==attemptId)throw conflict('Pipeline attempt changed; refresh before retrying');
      if(command.cancelRequestedAt)throw conflict('Cancelled steps are preserved; start a new build instead');
      if(command.status==='pending'&&isOpenRun(value,runId))return publicRun(run);
      // Older controllers could skip a retained retry before creating an attempt.
      const supersededReason='Superseded by latest queued source';
      const skippedRetry=retained&&command.status==='skipped'&&command.reason===supersededReason&&['failed','interrupted'].includes(attempt.status);
      if((!['failed','interrupted'].includes(command.status)&&!skippedRetry)||attempt.closureConfirmed!==true||attempt.historicalOnly)throw conflict('Original attempt must have confirmed closure before retrying');
      if(retained){
        command.retainedRetryAttemptId=attemptId;
        delete run.supersededBy;delete run.waitReason;
      }
      command.status='pending';delete command.admissionNotStarted;
      for(const key of ['retryAt','reason','waitReason','capacityRetryAt'])delete command[key];
      const descendants=new Set([node.key]);let changed=true;
      while(changed){changed=false;for(const item of run.nodes)if(!descendants.has(item.key)&&item.needs.some(key=>descendants.has(key))){descendants.add(item.key);changed=true;}}
      for(const item of run.commands){
        if(!descendants.has(item.id)||item.cancelRequestedAt||item.status!=='skipped')continue;
        const skippedBeforeAdmission=retained&&item.reason===supersededReason&&!item.attempts.length;
        if(item.reason==='Dependency did not succeed'||skippedBeforeAdmission){item.status='pending';delete item.reason;}
      }
      run.status='running';delete run.completedAt;openRun(value,runId);value.status='running';
      saveRun(run);save();return publicRun(run);
    },
  };
}
module.exports={PROTECTED_CANCEL,cancelActor,canReplaceWindowsRunner,canReplaceStagingAdmission,createPipelineControls,isIdleUnavailableRun,isIdleUnstartedBranchRun,isIdleApprovalRun,retireIdleRun,settleCancelledSteps,shouldReplaceFailedRun,skipCancelledCommands};
