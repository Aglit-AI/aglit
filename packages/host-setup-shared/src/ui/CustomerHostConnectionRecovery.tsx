/** Shared metadata-free recovery state; it never offers replacement or setup actions. */
export function CustomerHostConnectionRecovery(){
 return <main className="flex min-h-screen items-center justify-center bg-white px-6 py-16 text-neutral-950">
  <section role="status" aria-live="polite" className="max-w-md space-y-4 text-center">
   <span aria-hidden="true" className="mx-auto block h-3 w-3 animate-pulse rounded-full bg-neutral-950"/>
   <h1 className="text-2xl font-semibold">Reconnecting to your mini computer</h1>
   <p className="text-neutral-600">Your mini computer will appear here when the connection is ready.</p>
  </section>
 </main>;
}
