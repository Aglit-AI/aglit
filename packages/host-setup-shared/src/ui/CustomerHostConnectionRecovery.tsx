import { CustomerSetupStateHeader } from './CustomerSetupStateHeader';
/** Shared metadata-free recovery state; it never offers replacement or setup actions. */
export function CustomerHostConnectionRecovery({disconnected=false,connecting=false,connectFailed=false,onConnect}:{disconnected?:boolean;connecting?:boolean;connectFailed?:boolean;onConnect?:()=>void}={}){
 return <main className="aglit-host-setup-surface flex min-h-screen items-center justify-center bg-white px-6 py-16 text-neutral-950">
  <section role="status" aria-live="polite" className="max-w-md space-y-4 text-center">
   <CustomerSetupStateHeader active={!disconnected||connecting}
    title={disconnected?'Mini computer disconnected':'Reconnecting to your mini computer'}
    description={disconnected?'Connect when you’re ready to return to your desktop.':'Your mini computer will appear here when the connection is ready.'} />
   {disconnected&&connectFailed?<p role="alert" className="text-neutral-600">Could not connect. Please try again.</p>:null}
   {disconnected&&onConnect?<button type="button" disabled={connecting} onClick={onConnect} className="rounded-lg bg-neutral-950 px-5 py-2.5 font-medium text-white disabled:opacity-50">{connecting?'Connecting…':'Connect'}</button>:null}
  </section>
 </main>;
}
