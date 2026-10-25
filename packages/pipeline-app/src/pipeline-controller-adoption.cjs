'use strict';
/** Automatic orchestration only. Native package activation and canonical API
 * policies remain in the installed parent and its existing signed supervisor. */
function createAutomaticControllerAdoption({supervisor,sourcePreparer,initialCandidate,installedRuntime,onError=()=>{},intervalMs=60000}){
 if(!supervisor||!sourcePreparer&&!initialCandidate||!Number.isSafeInteger(intervalMs)||intervalMs<30000||intervalMs>3600000)throw Error('Bounded controller adoption configuration required');
 let stopped=false,timer,current,lastInstalledCheck=0,lastError='',status={phase:'idle'};
 function report(message){status={...status,error:message};if(lastError!==message){lastError=message;onError(Error(message));}}
 async function reconcile(){
  if(stopped)return;
  if(installedRuntime){
   const qualification=await installedRuntime.qualify().catch(()=>'unknown');
   await supervisor.qualifyParent(qualification);
   if(qualification!=='serving'){status={phase:qualification==='retired'?'parent-retired':'parent-unqualified'};return;}
  }
  const initial=supervisor.inspect();
  if(!initial.ready&&['idle','activating','interrupted'].includes(initial.phase)){
   try{if(initial.phase==='interrupted'||(sourcePreparer||initial.phase==='activating')&&supervisor.hasSelection()){let candidate;if(initialCandidate){try{candidate=await initialCandidate();}catch{/* The selected generation retains its independent custody authority. */}}await supervisor.restore(candidate);}else if(initialCandidate)await supervisor.adopt(await initialCandidate());else await supervisor.restore();}catch{report('Installed pipeline worker readiness or custody could not be confirmed.');}
  }
  if(sourcePreparer&&supervisor.inspect().phase!=='installing'){
   try{
    status={phase:'preparing-source'};
    const candidate=await sourcePreparer.prepare(supervisor.inspect().sourceCommit);
    if(stopped)return;
    status={phase:'adopting-controller',sourceCommit:candidate.manifest.sourceCommit};
    await supervisor.adopt(candidate);status={phase:'ready',sourceCommit:candidate.manifest.sourceCommit};lastError='';
   }catch{report('Automatic controller adoption is waiting for verified source, owner transfer or process custody.');}
  }
  if(stopped||!installedRuntime||Date.now()-lastInstalledCheck<600000)return;
  lastInstalledCheck=Date.now();
  try{
   const candidate=await installedRuntime.stage();
   if(!candidate)return;
   status={...status,installedPhase:'pending',installedVersion:candidate.version};
   // The updater's canonical main-only guard closes the worker and its SQL
   // custody before its native supervisor can activate a new installed parent.
   const observed=await installedRuntime.promote(candidate);
   if(!observed||observed.verified!==true||observed.version!==candidate.version||observed.sourceCommit!==candidate.sourceCommit)throw Error('Installed bootstrap observation differs');
   status={...status,installedPhase:'verified',installedVersion:observed.version};
  }catch{report('Installed controller bootstrap adoption is waiting for signed package readiness or positive pipeline owner closure.');}
 }
 function tick(){if(current)return current;current=reconcile().finally(()=>{current=undefined;});return current;}
 function start(){if(stopped)throw Error('Controller adoption is closed');if(timer)return;timer=setInterval(()=>{void tick().catch(()=>report('Controller adoption could not be confirmed.'));},intervalMs);timer.unref?.();void tick().catch(()=>report('Controller adoption could not be confirmed.'));}
 async function close(){stopped=true;if(timer)clearInterval(timer);await current;}
 return {start,tick,close,inspect:()=>({...status,...supervisor.inspect()})};
}
module.exports={createAutomaticControllerAdoption};
