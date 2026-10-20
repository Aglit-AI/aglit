/** Shared metadata-free recovery state; it never offers replacement or setup actions. */
export function CustomerHostConnectionRecovery({disconnected=false,connecting=false,connectFailed=false,onConnect}:{disconnected?:boolean;connecting?:boolean;connectFailed?:boolean;onConnect?:()=>void}={}){
 return <main className="flex min-h-screen items-center justify-center bg-white px-6 py-16 text-neutral-950">
  <section role="status" aria-live="polite" className="max-w-md space-y-4 text-center">
   <span aria-hidden="true" className={`mx-auto block h-3 w-3 rounded-full ${disconnected?'bg-neutral-400':'animate-pulse bg-neutral-950'}`}/>
   <h1 className="text-2xl font-semibold">{disconnected?'Mini computer disconnected':'Reconnecting to your mini computer'}</h1>
   <p className="text-neutral-600">{disconnected?'Connect when you’re ready to return to your desktop.':'Your mini computer will appear here when the connection is ready.'}</p>
   {disconnected&&onConnect?<button type="button" disabled={connecting} onClick={onConnect} className="rounded-lg bg-neutral-950 px-5 py-2.5 font-medium text-white disabled:opacity-50">{connecting?'Connecting…':'Connect'}</button>:null}
   {disconnected&&connectFailed?<p role="alert" className="text-neutral-600">Could not connect. Please try again.</p>:null}
  </section>
 </main>;
}
