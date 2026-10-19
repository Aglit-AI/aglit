/** Main-owned retries for an already administratively enrolled viewer. Callers
 * supply only its original authority/transport; this owns no VM lifetime. */
export function createManagedViewerRecovery<T>(options: {
  blocked:()=>boolean; assertOwner:()=>Promise<void>; detach:()=>Promise<void>;
  connect:()=>Promise<T>; publish:(value:T)=>void; failed:(error:unknown)=>void;
}) {
  let wanted=false,needed=false,epoch=0,invalidation=0,failures=0,nextAt=0;
  let timer:ReturnType<typeof setTimeout>|undefined;
  let attempt:Promise<boolean>|undefined,stopping:Promise<void>|undefined;
  const clear=()=>{if(timer)clearTimeout(timer);timer=undefined;};
  const cancel=()=>{wanted=false;needed=false;epoch++;clear();};
  // Invalidation fences an in-flight result without cancelling connection intent.
  // Keep failure backoff on that intent even if the failing controller invalidates.
  const currentIntent=(ticket:number)=>wanted&&epoch===ticket&&!options.blocked();
  const current=(ticket:number,revision:number)=>currentIntent(ticket)&&invalidation===revision;
  const schedule=()=>{
    if(!wanted||!needed||timer||attempt||stopping||options.blocked())return;
    const ticket=epoch;
    timer=setTimeout(()=>{timer=undefined;if(currentIntent(ticket))void run();},Math.max(0,nextAt-Date.now()));
    timer.unref();
  };
  function run():Promise<boolean>{
    if(attempt)return attempt;
    if(!wanted||!needed||stopping||options.blocked())return Promise.resolve(false);
    const ticket=epoch,revision=invalidation;
    attempt=(async()=>{
      try{
        await options.assertOwner();if(!current(ticket,revision))return false;
        await options.detach();if(!current(ticket,revision))return false;
        await options.assertOwner();if(!current(ticket,revision))return false;
        const value=await options.connect();
        if(!current(ticket,revision)){await options.detach();return false;}
        await options.assertOwner();
        if(!current(ticket,revision)){await options.detach();return false;}
        options.publish(value);needed=false;failures=0;nextAt=0;return true;
      }catch(error){
        if(currentIntent(ticket)){
          needed=true;failures=Math.min(failures+1,5);nextAt=Date.now()+Math.min(30000,1000*2**failures);
          try{options.failed(error);}catch{/* Diagnostics grant no recovery authority. */}
        }
        return false;
      }
    })().finally(()=>{attempt=undefined;schedule();});
    return attempt;
  }
  return {
    /** Explicit startup/manual Connect creates intent; a state poll never does. */
    connect:async()=>{clear();wanted=true;needed=true;epoch++;failures=0;nextAt=0;if(stopping)await stopping;return run();},
    invalidate:()=>{if(wanted){invalidation++;needed=true;schedule();}},
    retry:schedule,
    cancel,
    wanted:()=>wanted,
    /** Cancel first, interrupt the owned pending transport, then join its attempt. */
    stop:():Promise<void>=>{
      cancel();
      if(stopping)return stopping;
      const pending=attempt;
      stopping=(async()=>{let failure:unknown;try{await options.detach();}catch(error){failure=error;}await pending;if(failure)throw failure;})().finally(()=>{stopping=undefined;schedule();});
      return stopping;
    },
  };
}
