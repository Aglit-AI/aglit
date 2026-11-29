'use strict';
const STAGE_REPORT_MS=60000;
/** Automatic orchestration only. Native package activation and canonical API
 * policies remain in the installed parent and its existing signed supervisor. */
function createAutomaticControllerAdoption({supervisor,initialCandidate,installedRuntime,onError=()=>{},intervalMs=60000}){
 if(!supervisor||typeof initialCandidate!=='function'||!Number.isSafeInteger(intervalMs)||intervalMs<30000||intervalMs>3600000)throw Error('Bounded controller adoption configuration required');
 let stopped=false,timer,current,lastInstalledCheck=0,lastError='',status={phase:'idle'};
 function report(message,cause){status={...status,error:message};if(lastError!==message){lastError=message;const failure=Error(message);if(cause instanceof Error)failure.stack+='\nCaused by: '+cause.stack;onError(failure);}}
 async function reconcile(){
  if(stopped)return;
  if(installedRuntime){
   const qualification=await installedRuntime.qualify().catch(()=>'unknown');
   await supervisor.qualifyParent(qualification);
   if(qualification!=='serving'){status={phase:qualification==='retired'?'parent-retired':'parent-unqualified'};return;}
  }
  const initial=supervisor.inspect();
  if(initial.ready||['idle','activating','interrupted'].includes(initial.phase)){
   // Name the stage that has not settled. A restore that never resolves keeps
   // this reconcile pending forever (later ticks reuse it), which otherwise
   // leaves "unavailable during verified handoff" with no cause. Report only;
   // the pending operation keeps its original custody.
   let stage='candidate verification';const startedAt=Date.now();
   const watchdog=setInterval(()=>report('Controller adoption '+stage+' has not settled after '+
    Math.round((Date.now()-startedAt)/1000)+' s (supervisor phase '+initial.phase+', saved selection '+(supervisor.hasSelection()?'present':'absent')+').'),STAGE_REPORT_MS);
   watchdog.unref?.();
   try{
    const candidate=await initialCandidate();
    if(!initial.ready&&(initial.phase==='interrupted'||['idle','activating'].includes(initial.phase)&&supervisor.hasSelection())){
     stage='restore of the saved controller selection';
     await supervisor.restore(candidate);
    }
    // Reconcile even when restoration left the older worker ready, or a prior
    // handoff deferred for live owners. An unchanged candidate is a no-op.
    stage='adoption of the current candidate';
    await supervisor.adopt(candidate);
    lastError='';
   }catch(error){report('Installed pipeline worker readiness or custody could not be confirmed during '+stage+': '+
    (error instanceof Error?error.message:String(error)).slice(0,300),error);}
   finally{clearInterval(watchdog);}
  }else if(!initial.ready&&supervisor.hasSelection())
   report('Saved controller selection is not restored while the supervisor phase is '+initial.phase+'; waiting for that transition.');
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
