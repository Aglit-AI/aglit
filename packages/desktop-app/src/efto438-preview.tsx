import React from 'react';
import { createRoot } from 'react-dom/client';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { CompletionProofThumbnail } from '../../runtime-ui/src/components/tasks/InlineCompletionProof';
import '../../runtime-ui/src/index.css';
import '../../runtime-ui/src/appearance.css';
const image=(w:number,h:number,label:string)=>'data:image/svg+xml,'+encodeURIComponent('<svg xmlns="http://www.w3.org/2000/svg" width="'+w+'" height="'+h+'"><rect width="100%" height="100%" fill="#e0e7ff"/><rect x="12" y="12" width="'+(w-24)+'" height="'+(h-24)+'" rx="12" fill="#fff"/><text x="24" y="50" font-size="18" fill="#111827">'+label+'</text><rect x="24" y="72" width="'+(w-48)+'" height="20" rx="5" fill="#6366f1"/><rect x="24" y="110" width="'+(w-48)+'" height="'+(h-140)+'" rx="5" fill="#f1f5f9"/></svg>');
const tall=image(390,844,'Tall proof fixture · 390px');
const wide=image(1200,390,'Wide proof fixture · desktop');
function Fixture() {
  return <main style={{maxWidth:800,margin:'auto',padding:20}}>
    <h1 className="text-lg font-semibold">Completion proof · Dev component preview</h1>
    <p className="my-2 text-xs">Actual shared thumbnail and larger view; generated tall/wide fixtures. Live device routing is not exercised here.</p>
    {[1,4].map(count=><section key={count} className="my-4 rounded-lg border border-current/20 p-3">
      <h2>{count === 1 ? 'One proof' : 'Four proofs'}</h2>
      <div aria-label={count+' proofs'} className="my-3 flex min-w-0 flex-wrap items-start gap-2">
        {Array.from({length:count},(_,i)=><CompletionProofThumbnail key={i} proof={{id:String(i),assetUri:'/session-assets/fixture/preview/'+i+'.png',description:i%2?'Wide screenshot':'Tall screenshot'} as any} src={i%2?wide:tall} onRetry={()=>{}} />)}
      </div>
    </section>)}
    <section className="my-4 rounded-lg border border-current/20 p-3"><h2>Unavailable proof · text fallback</h2><div className="my-3 flex flex-wrap gap-2"><CompletionProofThumbnail proof={{id:'offline',description:'The task completion summary remains readable while the proof computer is offline.'} as any} failed onRetry={()=>{}} /></div></section>
  </main>
}
export function mount() {
  const host=document.createElement('div'); host.id='efto438-preview'; host.style.cssText='position:fixed;inset:0;z-index:99900;overflow:auto;background:var(--aglit-color-background,#fff);color:var(--aglit-color-text,#111)';
  document.body.appendChild(host);
  createRoot(host).render(<QueryClientProvider client={new QueryClient()}><Fixture /></QueryClientProvider>);
}
