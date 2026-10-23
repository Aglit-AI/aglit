import { useEffect, useState } from 'react';
import { CustomerLocalSetupPage } from './CustomerLocalSetupPage';
import type { CustomerHostComputerOption, CustomerHostComputersBridge } from '../contracts/customer-host-computers';

/** Local VM setup mounts without a backend account or host chat/control runtime. */
export function CustomerSetupEntry({embedded=false,accountsOnly=false,automaticStart=true}:{embedded?:boolean;accountsOnly?:boolean;automaticStart?:boolean}={}) {
  const [paused, setPaused] = useState(!automaticStart);
  const computers=(window as unknown as {electronAPI?:{hostComputers?:CustomerHostComputersBridge}}).electronAPI?.hostComputers;
  const [others,setOthers]=useState<CustomerHostComputerOption[]>([]);
  const [returning,setReturning]=useState(false),[returnError,setReturnError]=useState<string|null>(null);
  useEffect(()=>{let cancelled=false;if(!embedded&&computers)void computers.list().then(rows=>{if(!cancelled)setOthers(rows.filter(row=>!row.selected&&row.controls.state!=='unavailable'));}).catch(()=>{});return()=>{cancelled=true;};},[computers,embedded]);
  async function returnTo(computer:CustomerHostComputerOption){
    if(!computers||returning)return;setReturning(true);setReturnError(null);
    try{await computers.select(computer.id);}catch{setReturnError('Finish cancelling setup, then try again.');}finally{setReturning(false);}
  }
  useEffect(() => {
    // This entry does not mount App, which normally owns the desktop splash.
    // Local setup is ready without authentication or guest capabilities.
    const startup = window as unknown as {
      __AGLIT_HIDE_STARTUP_SPLASH__?: () => void;
      __AGLIT_REQUEST_STARTUP_HIDE__?: () => void;
    };
    const requestHide = startup.__AGLIT_HIDE_STARTUP_SPLASH__ ?? startup.__AGLIT_REQUEST_STARTUP_HIDE__;
    if (typeof requestHide === 'function') {
      requestHide();
      return;
    }
    const splash = document.getElementById('initial-startup-screen');
    if (!splash) return;
    splash.classList.add('startup-hidden');
    const timer = window.setTimeout(() => splash.remove(), 900);
    return () => window.clearTimeout(timer);
  }, []);

  if (paused) return <main className="flex min-h-screen items-center justify-center bg-white p-6 text-center text-neutral-950"><div className="space-y-4">
    <h1 className="text-2xl font-semibold">Development mini computer</h1>
    <p className="text-sm text-neutral-500">Automatic startup is paused.</p>
    <button type="button" className="rounded-lg bg-neutral-950 px-4 py-2 text-sm font-medium text-white" onClick={() => setPaused(false)}>Start mini computer</button>
  </div></main>;
  return <div className={embedded ? accountsOnly ? "flex min-h-screen items-center justify-center bg-white px-6 py-12" : "mx-auto min-h-screen max-w-xl bg-white px-6 py-12" : "min-h-screen bg-white"}>{others.length>0&&<nav aria-label="Other computers" className="mx-auto flex max-w-xl flex-wrap gap-2 px-6 pt-6">{others.map(computer=><button key={computer.id} type="button" disabled={returning} onClick={()=>void returnTo(computer)} className="rounded-lg border border-neutral-200 px-3 py-2 text-sm text-neutral-700 disabled:opacity-50">Return to {computer.name}</button>)}{returnError&&<p role="alert" className="w-full text-sm text-red-700">{returnError}</p>}</nav>}<CustomerLocalSetupPage embedded={embedded} accountsOnly={accountsOnly} /></div>;
}
