import { GENERATED_PUBLIC_API_ROUTE_SPECS } from '@aglit-ai/public-api-client';
import type { components } from '@aglit-ai/types/generated/public-api-types';
import { pipelineCleanupCompleted } from './pipeline-contract';
const style = `
:root{color-scheme:light;--ink:#181818;--muted:#606060;--line:#e3e3e3;--accent:#222222;--soft:#fafafa}
*{box-sizing:border-box}body{margin:0;background:var(--soft);color:var(--ink);font:13px -apple-system,BlinkMacSystemFont,Segoe UI,sans-serif}main{max-width:1520px;margin:auto;padding:32px}header{display:flex;align-items:center;justify-content:space-between;gap:24px;margin-bottom:24px}h1{font-size:28px;letter-spacing:-.8px;margin:7px 0}h2{font-size:18px;margin:0}h3{font-size:13px;margin:0}p{line-height:1.55}small,.muted{font-size:12px;color:var(--muted)}a{color:var(--accent);text-decoration:none}a:hover{text-decoration:underline}button,select,input{max-width:100%;font:inherit;border:1px solid #cfcfcf;background:#fff;color:var(--ink);border-radius:8px;padding:8px 11px;min-height:36px}button{cursor:pointer;margin:4px 5px 4px 0;font-weight:550}button:hover{background:#f5f5f5;border-color:#a0a0a0}button:disabled{color:#737373;background:#f5f5f5;border-color:var(--line);cursor:default;opacity:.8}button.primary{background:var(--accent);color:white;border-color:var(--accent)}button.primary:hover{background:#111111}button.primary:disabled{background:#e5e5e5;color:#737373;border-color:var(--line)}:focus-visible{outline:3px solid #555555;outline-offset:3px}summary{cursor:pointer}summary:hover{color:var(--accent)}[hidden]{display:none!important}.eyebrow{font-size:10px;letter-spacing:1.5px;font-weight:700;text-transform:uppercase;color:var(--accent)}header p{margin:0}.refresh-tools{display:flex;align-items:center;gap:12px;flex-wrap:wrap;justify-content:flex-end}.sync-state{font-size:11px;color:var(--muted)}.sync-state[data-state=error]{color:#222;font-weight:600}.mono{font:11px ui-monospace,SFMono-Regular,monospace;overflow-wrap:anywhere}.back{display:inline-block;margin:4px 0 20px;font-size:12px}.overview{display:grid;grid-template-columns:repeat(4,minmax(0,1fr));gap:14px;margin:0 0 26px}.overview-card{background:#fff;border:1px solid var(--line);border-radius:12px;padding:17px 18px}.overview-card strong{display:block;font-size:25px;line-height:1.35;letter-spacing:-.6px;font-variant-numeric:tabular-nums}.overview-card>span{display:block;margin:0 0 8px;font-size:11px;color:var(--muted);font-weight:600}.overview-card small{font-size:11px}.overview-card.warning{border-color:#aaaaaa}.overview-card.warning strong{font-weight:700}.flow{margin:0 0 28px}.flow-title{display:none}.stages{display:grid;grid-template-columns:minmax(190px,.7fr) 36px minmax(0,1fr) 36px minmax(0,1fr);gap:12px;align-items:start}.source{grid-column:1;grid-row:1;background:#fff;border:1px solid #e3e3e3;border-radius:12px;padding:20px}.source h3{line-height:1.5;margin-top:10px;font-size:16px}.source>small{letter-spacing:1.2px;font-weight:600;font-size:10px;color:var(--accent)}.source p{font-size:12px;color:var(--muted)}.source select{width:100%;font-size:11px;margin:4px 0 12px}.source .primary{width:100%;margin:0}.connector{grid-row:1;text-align:center;padding-top:24px}.connector small{display:block;font-size:10px;margin-top:6px}.arrow{border:1px solid #d0d0d0;width:32px;height:32px;min-height:32px;font-size:19px;padding:0;border-radius:50%;margin:0;background:#fff;color:var(--muted)}.arrow.enabled{color:var(--accent);border-color:#666666;background:#f5f5f5}.stage-column{grid-column:3;grid-row:1;min-width:0}.stage-column.production{grid-column:5}.stage{background:#fff;border:1px solid var(--line);border-radius:12px;overflow:hidden}.stage-heading{padding:18px;display:flex;justify-content:space-between;align-items:center;gap:8px;flex-wrap:wrap;border-bottom:1px solid var(--line);background:#fafafa}.stage-heading h3{font-size:15px;letter-spacing:-.2px}.stage-heading small{font-size:11px}.resources{padding:0 18px}.resource{padding:18px 0;border-bottom:1px solid var(--line)}.resource:last-child{border:0}.resource-top{display:flex;justify-content:space-between;align-items:center;gap:8px;flex-wrap:wrap;margin-bottom:5px}.resource p{font-size:12px;color:var(--muted);margin:9px 0}.status{display:inline-block;white-space:nowrap;font-size:10px;font-weight:550;color:#555555;background:#f2f2f2;padding:4px 7px;border-radius:5px}.status.good{color:#444444;background:#f2f2f2}.status.running{color:#333333;background:#eeeeee}.status.failed,.status.warning{color:#fff;background:#333;font-weight:650}.device{padding:18px 0;border-top:1px solid var(--line);position:relative}.device>small{font-size:11px;display:block;margin-top:5px;overflow-wrap:anywhere}.capacity{margin:12px 0;background:#fafafa;border:1px solid var(--line);border-radius:9px;padding:12px}.capacity-header{display:flex;justify-content:space-between;gap:8px;font-size:10px;color:var(--muted)}.capacity-grid{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:14px 16px;margin:14px 0 0}.capacity-grid dt{font-size:9px;text-transform:uppercase;letter-spacing:.6px;color:var(--muted)}.capacity-grid dd{margin:4px 0 0;font-size:15px;font-weight:550;font-variant-numeric:tabular-nums}.capacity-grid dd small{display:block;font-size:10px;font-weight:400;margin-top:3px}.capacity-issue{border-top:1px solid #cccccc;margin:12px 0 0;padding-top:10px;font-size:11px;color:#444444!important}.capacity-summary{margin-top:12px;font-size:11px;color:var(--muted)}.disk-meter{height:5px;border-radius:3px;background:#e5e5e5;overflow:hidden;margin-top:12px}.disk-meter span{display:block;height:100%;background:#777777}.disk-meter.warning span{background:#333333}.device .status{font-size:10px}.device .runtime-list:has(>small){margin-top:3px}.device .runtime-list>small{font-size:11px;color:var(--muted)}.device>div:first-child{display:flex;justify-content:space-between;align-items:center;gap:8px;margin-bottom:4px}.device strong{font-size:12px}.device-issue{font-size:11px;line-height:1.55;color:#444444!important;margin:8px 0}.device-diagnostics{border-top:1px solid var(--line);margin-top:12px;padding-top:12px;font-size:11px}.device-diagnostics summary{color:var(--muted)}.runtime-list{margin-top:8px}.runtime-row{display:flex;align-items:center;flex-wrap:wrap;gap:6px;padding:8px 0}.runtime-row>div{flex:1;min-width:120px}.runtime-row small{display:block;margin-top:4px;font-size:10px}.runtime-row button{font-size:10px;padding:5px 7px;margin:0}.runtime-list>p{font-size:11px;margin:5px 0}.runtime-list>button{margin:4px 0 0;padding:5px 7px;font-size:11px}.workflows{padding:16px;margin:14px 0 0;background:#fff;border:1px solid var(--line);border-radius:12px}.workflow-heading{display:flex;align-items:center;justify-content:space-between;gap:12px;margin-bottom:10px}.workflow-heading h3{font-size:10px;color:var(--muted);font-weight:700;text-transform:uppercase;letter-spacing:1px}.workflow-heading small{text-align:right;font-size:10px}.workflow-row{display:grid;grid-template-columns:minmax(0,1fr) auto;align-items:center;gap:12px;padding:12px;margin-top:8px;background:#fafafa;border:1px solid #e5e5e5;border-radius:8px}.workflow-panel summary{font-size:12px;font-weight:550;padding:4px 0}.workflow-panel summary .status{margin-left:6px}.team-panel{margin-top:14px}.team-panel>summary{display:flex;align-items:center;justify-content:space-between;gap:10px;padding:12px;border:1px solid var(--line);border-radius:8px;background:#fafafa}.team-panel>summary:before{content:"▸";font-size:11px;color:var(--muted)}.team-panel[open]>summary:before{content:"▾"}.team-panel>summary strong{flex:1}.team-body{padding-top:14px}.team-body>select{width:100%}.deploy-controls{display:flex;gap:8px;margin:8px 0 14px}.deploy-controls select{flex:1;min-width:0}.workflow-row strong{font-size:12px;font-weight:550}.workflow-row p{font-size:11px;color:var(--muted);line-height:1.5;margin:5px 0 0;overflow-wrap:anywhere}.workflow-row button{font-size:11px;padding:6px 10px;margin:0}.workflow-release{max-width:180px;font-size:11px}#message{font-size:12px;white-space:pre-wrap;color:#222222;background:#eeeeee;border-radius:8px;padding:12px}#message:empty{display:none}.preview,.gates{background:#f3f3f3;color:#444444;padding:10px 12px;border-radius:8px;font-size:11px;margin:12px 0}.pipeline-list{background:#fff;border:1px solid var(--line);border-radius:12px;overflow:hidden;margin-top:6px}.list-row{display:grid;grid-template-columns:2fr 1.2fr 1fr 1fr;gap:16px;align-items:center;padding:20px 24px;border-bottom:1px solid var(--line);color:var(--ink)}.list-row:last-child{border:0}.list-row:hover{background:#f5f5f5;text-decoration:none}.list-heading{background:#fafafa;color:var(--muted);font-size:10px;text-transform:uppercase;letter-spacing:1px;padding-top:13px;padding-bottom:13px}.list-row .status{justify-self:start}.list-row strong{font-size:14px}.list-row strong small{display:block;font-weight:400;font-size:11px;margin-top:5px}.list-state-label{display:none}#history{border:1px solid var(--line);background:#fff;border-radius:12px;padding:18px 20px;color:var(--muted);font-size:12px}#history .resource{padding:14px 0}#history>summary{font-weight:550;color:var(--ink)}dialog{width:calc(100% - 32px);max-width:660px;max-height:90vh;border:1px solid var(--line);border-radius:16px;padding:0;box-shadow:0 20px 90px #00000040;color:var(--ink)}dialog::backdrop{background:#0000005c}.dialog-content{padding:26px}.dialog-content h3{margin:20px 0 10px}.dialog-content textarea{width:100%;border:1px solid #cfcfcf;border-radius:8px;padding:12px;resize:vertical;font:12px ui-monospace,monospace}.dialog-footer{margin-top:20px;padding-top:12px;border-top:1px solid var(--line)}label{display:block;margin:12px 0;font-size:12px}input[type=checkbox]{margin-right:8px;min-height:0}.dialog-error{font-size:12px;color:#222222}
@media(max-width:1150px){main{padding:24px}.stages{grid-template-columns:minmax(165px,.65fr) 30px minmax(0,1fr) 30px minmax(0,1fr);gap:9px}.source,.workflows{padding:14px}.resources{padding:0 14px}.stage-heading{padding:14px}.overview-card{padding:14px}}
@media(max-width:900px){.stages{grid-template-columns:1fr}.source,.stage-column,.stage-column.production,.connector{grid-column:1;grid-row:auto}.connector{padding:2px;height:40px;position:relative}.connector:before{content:"";position:absolute;width:1px;background:#cccccc;top:0;bottom:0;left:50%}.arrow{transform:rotate(90deg);position:relative;width:28px;height:28px;min-height:28px;font-size:16px;margin-top:4px}.connector small{display:none}.source .primary{width:auto}.source select{max-width:520px;display:block}.workflows{margin:12px 0}.team-body{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:0 20px}.team-body>select,.team-body>.deploy-controls,.team-body>button{grid-column:1/-1}.team-body>button{justify-self:start}}
@media(max-width:560px){main{padding:20px 16px}header{align-items:flex-start;gap:12px;margin-bottom:20px}h1{font-size:24px}header p{font-size:11px}.refresh-tools{gap:4px;max-width:125px}.sync-state{font-size:10px;text-align:right}.overview{grid-template-columns:repeat(2,minmax(0,1fr));gap:10px;margin-bottom:20px}.overview-card{padding:12px}.overview-card strong{font-size:22px}.overview-card small{font-size:10px}.team-body{display:block}.list-heading{display:none}.list-row{grid-template-columns:repeat(2,minmax(0,1fr));padding:18px 16px;gap:12px}.list-row>strong{grid-column:1/-1}.list-row>.mono{grid-column:1/-1}.list-state-label{display:inline}.list-row .status{font-size:11px}.dialog-content{padding:20px}.workflow-row{padding:10px}.source,.stage-heading{padding:16px}}

.home-alert{border:1px solid #aaa;border-radius:10px;background:#fff;padding:18px 20px;margin-bottom:24px}.home-alert h2{font-size:16px}.home-alert p{margin:7px 0 0;color:var(--muted);font-size:12px;overflow-wrap:anywhere}.home-section{margin:26px 0}.home-section-heading{display:flex;justify-content:space-between;align-items:baseline;gap:16px;margin-bottom:12px}.home-section-heading h2{font-size:16px}.home-section-heading p{margin:0;font-size:11px;color:var(--muted)}.home-flow-list{background:#fff;border:1px solid var(--line);border-radius:12px;overflow:hidden}.home-flow-row{display:grid;grid-template-columns:minmax(150px,.7fr) repeat(2,minmax(0,1fr));gap:24px;padding:20px;border-top:1px solid var(--line)}.home-flow-row:first-child{border-top:0}.home-flow-name h3{font-size:14px;margin-bottom:8px}.home-flow-name a{font-size:11px;text-decoration:underline;text-underline-offset:3px}.home-channel>div:first-child{display:flex;align-items:center;gap:8px;flex-wrap:wrap}.home-channel h3{font-size:12px}.home-channel p{font-size:11px;color:var(--muted);line-height:1.5;margin:7px 0}.home-channel .home-reasons{margin-bottom:0}.home-reasons{margin:9px 0 0;padding-left:16px;font-size:11px;color:#444;line-height:1.55;overflow-wrap:anywhere}.home-reasons li+li{margin-top:4px}.home-team{background:#fff;border:1px solid var(--line);border-radius:12px;margin-top:14px;overflow:hidden}.home-team-heading{display:flex;justify-content:space-between;align-items:flex-start;gap:16px;padding:17px 20px;background:#fafafa;border-bottom:1px solid var(--line)}.home-team-heading h3{font-size:13px}.home-team-heading p{font-size:11px;margin:5px 0 0;color:var(--muted)}.home-team-heading a{font-size:11px;white-space:nowrap;text-decoration:underline;text-underline-offset:3px}.home-device{display:grid;grid-template-columns:minmax(110px,.6fr) minmax(150px,.8fr) minmax(0,1.8fr) auto;gap:18px;align-items:start;padding:17px 20px;border-top:1px solid var(--line)}.home-device:first-child{border-top:0}.home-device strong{display:block;font-size:12px}.home-device small{display:block;font-size:10px;line-height:1.5;margin-top:5px}.home-device .mono{font-size:10px}.home-device .status{margin-bottom:5px}.home-device .home-reasons{margin-top:0}.home-device>a{font-size:11px;text-decoration:underline;text-underline-offset:3px;white-space:nowrap}.home-device-heading{font-size:10px;text-transform:uppercase;letter-spacing:.8px;color:var(--muted);padding-top:11px;padding-bottom:11px;background:#fafafa}.home-more{font-size:11px;color:var(--muted);margin-top:5px}.device{scroll-margin-top:20px}
@media(max-width:1000px){.home-device{grid-template-columns:minmax(95px,.6fr) minmax(140px,.8fr) minmax(0,1.5fr);gap:14px}.home-device>a{grid-column:3}.home-device-heading>span:last-child{display:none}.home-flow-row{gap:16px}}
@media(max-width:650px){.home-section-heading{display:block}.home-section-heading p{margin-top:6px}.home-flow-row{grid-template-columns:1fr;gap:15px;padding:18px}.home-flow-name{display:flex;justify-content:space-between;align-items:center;gap:12px}.home-flow-name h3{margin:0}.home-channel{border-top:1px solid var(--line);padding-top:13px}.home-team-heading{padding:16px;flex-wrap:wrap;gap:8px}.home-device{grid-template-columns:1fr;gap:10px;padding:16px}.home-device-heading{display:none}.home-device>a{grid-column:1}.home-device>div:first-child{display:flex;align-items:baseline;justify-content:space-between;gap:12px}.home-device>div:first-child small{margin:0}.home-alert{padding:16px}}
`;
function browser(cleanupCompleted: typeof pipelineCleanupCompleted) {
  const routes = (window as unknown as {pipelineRoutes:Record<string,string>}).pipelineRoutes;
  const message=document.querySelector('#message')!;
  const sourceRoot=document.querySelector('#source')!;
  const append=(parent:Node,...children:Node[])=>{for(const child of children)parent.appendChild(child);};
  const element=<K extends keyof HTMLElementTagNameMap>(tag:K,text?:string,cls?:string)=>{const el=document.createElement(tag);if(text)el.textContent=text;if(cls)el.className=cls;return el;};
  const button=(label:string,fn:()=>Promise<void>)=>{const el=element('button',label) as HTMLButtonElement;el.onclick=async()=>{el.disabled=true;try{message.textContent='';await fn();}catch(e){message.textContent=e instanceof Error?e.message:'Request failed';const dialogError=document.querySelector('.dialog-error');if(dialogError)dialogError.textContent=message.textContent;}finally{el.disabled=false;}};return el;};
  async function api(name:string,body?:unknown){
    const csrf=document.cookie.split(';').map(x=>x.trim()).find(x=>x.startsWith('aglit_csrf_token='));
    const controller=new AbortController();const timeout=setTimeout(()=>controller.abort(),15000);
    try{
      const response=await fetch(routes[name],{method:body?'POST':'GET',credentials:'same-origin',signal:controller.signal,headers:body?{'Content-Type':'application/json','X-AGLIT-CSRF':csrf?decodeURIComponent(csrf.split('=').slice(1).join('=')):''}:{},body:body?JSON.stringify(body):undefined});
      if(response.status===401||response.status===403)throw Error('Your Pipeline session needs attention. Reload to sign in again.');
      const data=await response.json() as {error?:string};if(!response.ok)throw Error(data.error||'Request failed');return data;
    }catch(error){if(controller.signal.aborted)throw Error('Pipeline request timed out. Your last view is still shown; retry Refresh.');throw error;}finally{clearTimeout(timeout);}
  }
  async function command(body:Record<string,unknown>){await api('command',{...body,requestId:crypto.randomUUID()});await refresh();}
  type Snapshot=components['schemas']['PipelineSnapshot'];
  const cleanupLabel=(job:Job,id:string)=>{
    const outcome=job.maintenanceCompletion?.[id];
    if(cleanupCompleted(job,id))return outcome!.diskFreeBytes!<outcome!.minimumFreeBytes?'Completed · target unmet':'Completed';
    return outcome?outcome.state+' · '+outcome.reason.replace(/-/g,' '):'Waiting for verified completion';
  };
  const workflowFailed=(job:Job)=>job.state==='failed'||job.deviceIds.some(id=>job.maintenanceCompletion?.[id]?.state==='failed'&&!cleanupCompleted(job,id));
  type Source={headSha:string;commits:{sha:string;message:string;url?:string}[]};
  let sourceCache:Source|null=null;let sourceCheckedAt=0;
  let requestedPanels:string[]=[];let requestedDevice:string|undefined;
  let refreshError:string|null=null;
  let lastRenderKey='';let refreshPending:Promise<void>|undefined;let refreshAgain=false;let refreshCommits=false;
  const syncState=document.querySelector<HTMLElement>('#sync-state')!;
  async function commits(force:boolean){
    if(!force&&sourceCache&&Date.now()-sourceCheckedAt<120000)return sourceCache;
    try{sourceCache=await api('commits') as Source;sourceCheckedAt=Date.now();return sourceCache;}catch{sourceCache=null;return null;}
  }
  function refresh(forceCommits=false):Promise<void>{
    refreshAgain=true;refreshCommits=refreshCommits||forceCommits;
    if(!refreshPending)refreshPending=(async()=>{
      try{do{refreshAgain=false;const force=refreshCommits;refreshCommits=false;await refreshOnce(force);}while(refreshAgain);}
      finally{refreshPending=undefined;}
    })();
    return refreshPending;
  }
  // Include time-dependent decisions so an unchanged sample cannot stay fresh forever.
  const fresh=(time:number|null|undefined)=>time!==null&&time!==undefined&&Date.now()>=time&&Date.now()-time<120000;
  async function refreshOnce(forceCommits:boolean){
    syncState.textContent='Updating…';syncState.dataset.state='loading';
    let data:Snapshot;let source:Source|null;
    try{[data,source]=await Promise.all([api('snapshot') as Promise<Snapshot>,commits(forceCommits)]);}
    catch(error){syncState.textContent='Update failed · Retry refresh';syncState.dataset.state='error';throw error;}
    if(refreshError&&message.textContent===refreshError)message.textContent='';refreshError=null;
    syncState.textContent='Updated '+new Date().toLocaleTimeString([],{hour:'2-digit',minute:'2-digit'});syncState.dataset.state='ready';
    const freshness=[...data.inventory.map(i=>[fresh(i.observedAt),'computerMetrics' in i&&fresh(i.computerMetrics?.sampledAt),'health' in i&&fresh(i.health?.checkedAt)]),...(data.observations||[]).map(o=>[fresh(o.checkedAt),fresh(o.computerMetrics?.sampledAt),fresh(o.health?.checkedAt)]),(data.policies||[]).flatMap(p=>p.steps.filter(s=>s.type==='not-before').map(s=>Date.now()>=s.notBefore))];
    const renderKey=JSON.stringify([location.hash,data,source,freshness]);
    if(renderKey===lastRenderKey)return;
    const activeLabel=document.activeElement?.getAttribute('aria-label');
    const expanded=new Set([...Array.from(document.querySelectorAll<HTMLDetailsElement>('details[data-panel][open]')).map(d=>d.dataset.panel),...requestedPanels]);
    const selectedSha=(sourceRoot.querySelector('select') as HTMLSelectElement|null)?.value;
    const selections=new Map((Array.from(document.querySelectorAll('#flows select[aria-label]')) as unknown as HTMLSelectElement[]).map(s=>[s.getAttribute('aria-label')!,s.value]));
    const restoreSelection=(s:HTMLSelectElement)=>{const value=selections.get(s.getAttribute('aria-label')!);if(value!==undefined&&Array.from(s.options).some(o=>o.value===value))s.value=value;};
    const root=document.querySelector('#flows')!;root.replaceChildren();sourceRoot.replaceChildren();
    const devices=data.teams.flatMap(t=>t.devices);
    const deviceCapacity=(id:string)=>{const inv=data.inventory.find(i=>i.deviceId===id),observation=data.observations?.find(o=>o.deviceId===id);const stored=inv&&'computerMetrics' in inv?inv.computerMetrics:undefined,observed=observation?.computerMetrics;return observed&&(!stored||observed.sampledAt>stored.sampledAt)?observed:stored;};
    const capacityCounts=(ids:string[])=>{let low=0,unknown=0;for(const id of ids){const m=deviceCapacity(id);if(!m||!fresh(m.sampledAt)||m.diskFreeBytes===null)unknown++;else if(m.diskFreeBytes<50e9)low++;}return {low,unknown};};
    const capacity=capacityCounts(devices.map(d=>d.deviceId));
    const healthy=devices.filter(d=>{const inv=data.inventory.find(i=>i.deviceId===d.deviceId),obs=data.observations?.find(o=>o.deviceId===d.deviceId);const samples=[inv&&'health' in inv?inv.health:undefined,obs?.health].filter((h):h is NonNullable<typeof h>=>!!h).sort((a,b)=>b.checkedAt-a.checkedAt);return samples[0]?.state==='healthy'&&fresh(samples[0].checkedAt);}).length;
    const activeJobs=data.jobs.filter(j=>['queued','dispatching','running','uncertain'].includes(j.state));
    const cleanup=devices.map(d=>{const job=data.jobs.find(j=>j.action==='maintenance'&&j.deviceIds.includes(d.deviceId));const result=job?.maintenanceCompletion?.[d.deviceId];return job&&cleanupCompleted(job,d.deviceId)?'succeeded':result?.state||((job?.maintenance?.[d.deviceId]||job&&['queued','running'].includes(job.state))?'pending':job?.state==='failed'?'failed':'unknown');});
    const pending=cleanup.filter(s=>s==='pending').length,failed=cleanup.filter(s=>s==='failed').length;
    const overview=document.querySelector('#overview')!;overview.replaceChildren();
    const metric=(title:string,value:string,detail:string,tone='')=>{const card=element('div',undefined,'overview-card '+tone);append(card,element('span',title),element('strong',value),element('small',detail));append(overview,card);};
    metric('Active executions',String(activeJobs.length),activeJobs.some(j=>j.state==='uncertain')?'Includes uncertain outcomes':'Queued or running across devices',activeJobs.some(j=>j.state==='uncertain')?'warning':'');
    metric('Healthy devices',healthy+' / '+devices.length,'Fresh app health observations',devices.length>0&&healthy===devices.length?'good':'');
    metric('Below cleanup target',String(capacity.low),'50 GB target · Deployment checks are separate'+(capacity.unknown?' · '+capacity.unknown+' unknown':''),capacity.low||capacity.unknown?'warning':'good');
    metric('Device cleanup',failed?failed+' failed':pending?pending+' pending':'No pending tasks',failed?'Inspect device workflow results':pending?'Waiting for verified completion':'Latest cleanup requests',failed?'warning':'');
    const finishRender=()=>{
      lastRenderKey=renderKey;
      if(activeLabel){const target=Array.from(document.querySelectorAll<HTMLElement>('[aria-label]')).find(e=>e.getAttribute('aria-label')===activeLabel);target?.focus({preventScroll:true});}
      if(requestedPanels.length){const target=requestedDevice?Array.from(root.querySelectorAll<HTMLElement>('[data-device-id]')).find(e=>e.dataset.deviceId===requestedDevice):Array.from(root.querySelectorAll<HTMLDetailsElement>('details[data-panel]')).find(e=>e.dataset.panel===requestedPanels[0]);if(target){target.scrollIntoView({block:'start'});target.tabIndex=-1;target.focus({preventScroll:true});requestedPanels=[];requestedDevice=undefined;}}
    };
    append(sourceRoot,element('small','SOURCE'),element('h3','GitHub · master'));
    const select=element('select') as HTMLSelectElement;select.setAttribute('aria-label','GitHub master revision');
    for(const commit of source?.commits||[]){const option=element('option',commit.sha.slice(0,12)+' · '+commit.message) as HTMLOptionElement;option.value=commit.sha;append(select,option);}
    if(selectedSha&&source?.commits.some(c=>c.sha===selectedSha))select.value=selectedSha;
    append(sourceRoot,element('p',source?.headSha?'Latest on master · '+source.headSha.slice(0,12):'GitHub is not connected. No revision or deployment status is assumed.'),select);
    const releases=data.jobs.filter(j=>j.action==='build'&&j.state==='succeeded');
    const workflowSteps=(deployment:Job|undefined)=>{const latest=new Map<string,Job>();for(const job of deployment?data.jobs.filter(j=>j.workflowForDeploy===deployment.id):[]){const key=job.action+':'+job.deviceIds.join(',');if(!latest.has(key))latest.set(key,job);}return [...latest.values()];};
    const canaryVerified=(releaseId:string)=>{const release=releases.find(r=>r.id===releaseId);return !!release&&data.teams.find(t=>t.channel==='canary')!.devices.every(d=>{
      const job=data.jobs.find(j=>j.action==='canary'&&j.deviceIds.includes(d.deviceId)),result=job?.results?.[d.deviceId];
      return job?.releaseId===releaseId&&job.state==='succeeded'&&!!result&&result.generations.some(g=>g.id===result.activeGenerationId&&g.live&&g.gitCommit===release.sha)&&!data.jobs.some(r=>r.action==='permission-reset'&&r.createdAt>=job.createdAt&&r.deviceIds.includes(d.deviceId)&&r.state!=='cancelled')&&data.jobs.some(j=>j.action==='sanity'&&j.channel==='canary'&&j.state==='succeeded'&&j.createdAt>=job.updatedAt&&j.results?.[d.deviceId]?.activeGenerationId===result.activeGenerationId&&j.results[d.deviceId].generations.some(g=>g.id===result.activeGenerationId&&g.live&&g.gitCommit===release.sha));
    });};
    const selected=location.hash.slice(1);(document.querySelector('#history') as HTMLElement).hidden=!selected;const flows=data.flows||[];
    document.querySelector('h1')!.textContent=flows.find(f=>f.id===selected)?.name||'Pipelines';
    if(!flows.some(f=>f.id===selected)){
      sourceRoot.setAttribute('hidden','');
      (document.querySelector('#history') as HTMLElement).hidden=true;
      type Channel='canary'|'production';
      type Team=Snapshot['teams'][number];
      type Device=Team['devices'][number];
      type Report={device:Device;status:string;reasons:string[];serving:string;target:string|undefined;cleanup:string;sanity:string;healthSummary:string;verified:boolean};
      const policyFor=(flowId:string,channel:Channel)=>data.policies?.find(p=>p.flowId===flowId&&p.channel===channel);
      const deploymentFor=(channel:Channel)=>data.jobs.find(j=>j.action===(channel==='canary'?'canary':'promote'));
      const latestBuild=releases.find(j=>j.build?.receiptDigest),latestBuildAttempt=data.jobs.find(j=>j.action==='build');
      const humanReason=(reason:string)=>reason.replace(/-/g,' ');
      const displayReason=(reason:string)=>devices.reduce((text,device)=>text.split(device.deviceId).join(device.name),reason);
      const inventoryReasons:Record<string,string>={'inventory-endpoint-missing':'Controller inventory endpoint needs an update','host-key-rejected':'Registered host key was rejected','ssh-authentication-failed':'Device SSH authentication failed','device-identity-mismatch':'Device identity verification failed','transport-timeout':'Device inventory probe timed out','guest-control-failed':'Device controller could not be inspected','collector-not-configured':'Inventory collector is not configured'};
      const homeLink=(label:string,flowId:string,channel?:Channel,deviceId?:string)=>{
        const link=element('a',label) as HTMLAnchorElement;link.href='#'+flowId;
        link.onclick=event=>{if(event.button===0&&!event.metaKey&&!event.ctrlKey&&!event.shiftKey&&!event.altKey){requestedPanels=channel?[flowId+'-'+channel+'-team',flowId+'-'+channel+'-Device cleanup',flowId+'-'+channel+'-Runtime sanity check']:[];requestedDevice=deviceId;}};
        return link;
      };
      const policyReasons=(policy:Policy|undefined,releaseId:string|undefined)=>{
        const reasons:string[]=[];
        if(!policy?.deployEnabled)reasons.push('Deployments disabled');
        for(const step of policy?.steps||[]){if(step.type==='not-before'&&Date.now()<step.notBefore)reasons.push('Release window opens '+new Date(step.notBefore).toLocaleString());else if(step.type==='manual-qa'&&(!releaseId||!policy!.approvals.some(a=>a.releaseId===releaseId&&a.stepId===step.id)))reasons.push('QA required: '+step.label);}
        return reasons;
      };
      const reports=new Map<Channel,Report[]>();
      for(const team of data.teams){
        const deployment=deploymentFor(team.channel),policy=policyFor('desktop',team.channel);
        const target=deployment?.sha||releases.find(r=>r.id===deployment?.releaseId)?.sha;
        reports.set(team.channel,team.devices.map(device=>{
          const reasons=policyReasons(policy,deployment?.releaseId);
          const inv=data.inventory.find(i=>i.deviceId===device.deviceId),observation=data.observations?.find(o=>o.deviceId===device.deviceId);
          const observed=!!inv&&fresh(inv.observedAt)&&(!observation||observation.status==='available'&&fresh(observation.checkedAt));
          const generation=inv&&'generations' in inv?inv.generations.find(g=>g.id===inv.activeGenerationId&&g.live):undefined;
          const activeGenerationId=inv&&'activeGenerationId' in inv?inv.activeGenerationId:undefined;
          const serving=observed&&generation?.gitCommit?generation.gitCommit:undefined;
          const healthSamples=[inv&&'health' in inv?inv.health:undefined,observation?.health].filter((h):h is NonNullable<typeof h>=>!!h).sort((a,b)=>b.checkedAt-a.checkedAt);
          const health=healthSamples[0],m=deviceCapacity(device.deviceId);
          if(!observed)reasons.push(observation&&observation.status!=='available'?(inventoryReasons[observation.reason]||'Inventory unavailable'):inv?.observedAt?'Inventory is stale':'No successful inventory');
          else if(!serving)reasons.push('Serving revision is unknown');
          const operation=inv&&'operationState' in inv?inv.operationState:undefined;
          if(!operation)reasons.push('Controller operation state is unknown');else if(operation!=='idle')reasons.push('Controller operation is active');
          if(inv&&'untrackedRuntimeCount' in inv&&inv.untrackedRuntimeCount)reasons.push(inv.untrackedRuntimeCount+' untracked runtimes need inspection');
          if(!health||!fresh(health.checkedAt))reasons.push('Fresh app health is unavailable');
          else if(health.state!=='healthy')reasons.push('App '+health.state+' · '+humanReason(health.reason));
          if(!m||!fresh(m.sampledAt)||m.diskFreeBytes===null)reasons.push('Fresh disk capacity is unavailable');
          const targeted=!!deployment?.deviceIds.includes(device.deviceId);
          const latestForDevice=data.jobs.find(j=>j.action===(team.channel==='canary'?'canary':'promote')&&j.deviceIds.includes(device.deviceId));
          const deviceDeployment=targeted?deployment:latestForDevice?.sha===target?latestForDevice:undefined;
          const workflow=workflowSteps(deviceDeployment).filter(j=>j.deviceIds.includes(device.deviceId));
          const workflowStatus=(action:'maintenance'|'sanity')=>{
            const recentCleanup=action==='maintenance'?data.jobs.find(j=>j.action==='maintenance'&&j.deviceIds.includes(device.deviceId)&&j.createdAt>(deviceDeployment?.updatedAt??0)):undefined;
            const job=recentCleanup||workflow.find(j=>j.action===action);
            if(!job)return targeted?'Not recorded':'Not scheduled';
            if(deviceDeployment?.workflowBypasses?.some(b=>b.workflowId===job.id))return 'Bypassed';
            const completion=job.maintenanceCompletion?.[device.deviceId];
            if(action==='maintenance'&&completion)return cleanupLabel(job,device.deviceId);
            if(action==='maintenance'&&job.state==='succeeded')return 'Waiting for completion';
            return job.state;
          };
          const cleanup=workflowStatus('maintenance'),sanity=workflowStatus('sanity');
          const recentCleanup=data.jobs.find(j=>j.action==='maintenance'&&j.deviceIds.includes(device.deviceId)&&j.createdAt>(deviceDeployment?.updatedAt??0)&&!workflow.some(step=>step.id===j.id));
          if(recentCleanup){const completion=recentCleanup.maintenanceCompletion?.[device.deviceId];if(workflowFailed(recentCleanup))reasons.push('Latest cleanup failed'+(completion?.reason?' · '+humanReason(completion.reason):recentCleanup.error?' · '+recentCleanup.error:''));else if(['queued','dispatching','running','uncertain'].includes(recentCleanup.state)||recentCleanup.state==='succeeded'&&!cleanupCompleted(recentCleanup,device.deviceId))reasons.push('Latest cleanup is waiting for verified completion');}
          for(const job of workflow){
            const completion=job.maintenanceCompletion?.[device.deviceId],label=job.action==='maintenance'?'Cleanup':'Sanity check';
            if(deviceDeployment?.workflowBypasses?.some(b=>b.workflowId===job.id)){reasons.push(label+' was bypassed');continue;}
            if(workflowFailed(job))reasons.push(label+' failed'+(completion?.reason?' · '+humanReason(completion.reason):job.error?' · '+job.error:''));
            else if(job.state==='cancelled')reasons.push(label+' was cancelled');
            else if(['queued','dispatching','running','uncertain'].includes(job.state)||job.action==='maintenance'&&job.state==='succeeded'&&!cleanupCompleted(job,device.deviceId))reasons.push('Waiting for '+label.toLowerCase()+(job.blockingReason?' · '+job.blockingReason:''));
          }
          if(deviceDeployment){for(const action of ['maintenance','sanity'])if(!workflow.some(j=>j.action===action))reasons.push((action==='maintenance'?'Cleanup':'Sanity check')+' workflow is not recorded');}
          if(!deployment)reasons.push(latestBuild?'No deployment requested for the latest build':'No successful sealed build is available');
          else if(targeted){
            if(deployment.blockingReason)reasons.unshift(deployment.blockingReason);
            if(deployment.state==='failed')reasons.unshift(deployment.error||'Latest deployment failed');
            if(deployment.state==='uncertain')reasons.unshift('Deployment outcome is uncertain · Reconciliation required');
            if(deployment.state==='cancelled')reasons.push('Latest deployment was cancelled');
            if(deployment.state==='queued'&&!workflow.length)reasons.push('Pre-deploy workflows have not been recorded');
          }else if(!serving||serving!==target)reasons.push('Not targeted by the latest deployment');
          if(target&&serving&&serving!==target)reasons.push('Serving a different revision');
          const matchingDeployment=!!target&&latestForDevice?.state==='succeeded'&&latestForDevice.sha===target;
          if(serving===target&&target&&!matchingDeployment)reasons.push('Successful deployment to this device is not recorded');
          if(team.channel==='canary'&&matchingDeployment&&serving===target&&!data.jobs.some(j=>j.action==='sanity'&&j.channel==='canary'&&j.state==='succeeded'&&j.createdAt>=latestForDevice!.updatedAt&&j.results?.[device.deviceId]?.activeGenerationId===activeGenerationId&&j.results?.[device.deviceId]?.generations.some(g=>g.id===activeGenerationId&&g.live&&g.gitCommit===target)))reasons.push('Post-deploy sanity is not verified');
          if(team.channel==='canary'&&latestForDevice&&data.jobs.some(j=>j.action==='permission-reset'&&j.state!=='cancelled'&&j.createdAt>=latestForDevice.createdAt&&j.deviceIds.includes(device.deviceId)))reasons.push('Permissions reset since latest deployment · Rerun Squad canary');
          const active=activeJobs.find(j=>j.deviceIds.includes(device.deviceId)&&!j.reconciledDeviceIds?.includes(device.deviceId)&&!['build','inventory','sanity'].includes(j.action)&&!(j.action==='reconcile'&&!j.verifyLegacyController));
          if(active&&active.id!==deployment?.id&&active.action!=='maintenance')reasons.unshift(active.action+' '+active.state+' · Device is owned by another command');
          const unique=[...new Set(reasons)];
          const verified=unique.length===0&&!!target&&serving===target&&matchingDeployment;
          const status=verified?'Verified':targeted&&deployment?.state==='running'?'Deploying':targeted&&deployment?.state==='queued'?(deployment.blockingReason?'Blocked':'Waiting for workflows'):targeted&&deployment?.state==='uncertain'?'Outcome unknown':targeted&&deployment?.state==='failed'?'Deployment failed':targeted&&deployment?.state==='cancelled'?'Cancelled':!deployment?'Not scheduled':!targeted&&serving!==target?'Not targeted':unique.length?'Needs attention':'Not verified';
          const healthSummary=health&&fresh(health.checkedAt)?'App '+health.state+' · Main '+(health.mainHealthy===null?'unknown':health.mainHealthy?'healthy':'failed')+' · Remote '+(health.remoteHealthy===null?'unknown':health.remoteHealthy?'healthy':'failed'):'App health unknown';
          return {device,status,reasons:unique,serving:serving?.slice(0,12)||'Unknown',target,cleanup,sanity,healthSummary,verified};
        }));
      }
      const stageReport=(flow:NonNullable<Snapshot['flows']>[number],channel:Channel)=>{
        const resources=flow.resources.filter(r=>r.stage===channel),managed=resources.some(r=>r.integration==='desktop-runner');
        const deployment=managed?deploymentFor(channel):undefined;
        const reasons=policyReasons(policyFor(flow.id,channel),deployment?.releaseId);
        for(const resource of resources){if(resource.integration==='pending')reasons.push(resource.name+' · Release adapter not connected');else if(resource.integration==='local')reasons.push(resource.name+' · Local development only');}
        const deviceReports=managed?reports.get(channel)||[]:[];
        if(managed){
          if(!deviceReports.length)reasons.push('No managed devices are configured');
          if(!deployment)reasons.push(latestBuild?'Build available · No deployment requested':'No successful sealed build is available');
          else if(deployment.blockingReason)reasons.push(deployment.blockingReason);
          else if(['failed','uncertain','cancelled'].includes(deployment.state))reasons.push('Latest deployment '+deployment.state+(deployment.error?' · '+deployment.error:''));
          if(channel==='production'&&deployment?.releaseId&&!canaryVerified(deployment.releaseId))reasons.push('Verified Squad canary and post-deploy sanity required');
          const needsAttention=deviceReports.filter(r=>!r.verified);
          if(needsAttention.length)reasons.push(needsAttention.length+' of '+deviceReports.length+' devices not verified');
        }
        if(!resources.length)reasons.push('No release resources configured');
        const unique=[...new Set(reasons)],verified=managed&&deviceReports.length>0&&deviceReports.every(r=>r.verified)&&unique.length===0;
        return {reasons:unique,verified,label:verified?'Verified':!managed?'Not connected':deployment?.state==='running'&&!unique.length?'Deploying':unique.length?'Needs attention':'Not verified',devices:deviceReports};
      };
      const flowReports=flows.map(flow=>({flow,canary:stageReport(flow,'canary'),production:stageReport(flow,'production')}));
      const unverifiedDevices=[...reports.values()].flat().filter(r=>!r.verified);
      const attention=flowReports.filter(r=>!r.canary.verified||!r.production.verified);
      const alert=element('section',undefined,'home-alert');alert.setAttribute('aria-label','Release workflow summary');
      append(alert,element('h2',attention.length||!flowReports.length||!source||!latestBuildAttempt||latestBuildAttempt.state!=='succeeded'?'Release workflows need attention':'All connected release workflows verified'),element('p',unverifiedDevices.length?unverifiedDevices.length+' of '+devices.length+' managed devices are not verified for their environment’s latest deployment. See the blocking reasons below.':devices.length?'Managed device deployments are verified. Review any resource adapters that still need connection.':'No managed device deployment evidence is available.'));
      if(!source)append(alert,element('p','GitHub source is unavailable. Refresh before selecting a new build.'));
      append(alert,element('p',latestBuildAttempt?'Latest build · '+latestBuildAttempt.state+' · '+(latestBuildAttempt.sha?.slice(0,12)||'Revision unknown')+(latestBuildAttempt.error?' · '+latestBuildAttempt.error:latestBuildAttempt.blockingReason?' · '+latestBuildAttempt.blockingReason:''):'No build history is available.'));
      append(alert,element('p','Installer readiness is checked before deployment. A successful build alone does not confirm that the approved installer archive is ready.'));
      if(source?.headSha)append(alert,element('p','GitHub master · '+source.headSha.slice(0,12),'mono'));
      append(root,alert);
      const releasesSection=element('section',undefined,'home-section'),releaseHeading=element('div',undefined,'home-section-heading');
      append(releaseHeading,element('h2','Release pipelines'),element('p','Workflow and device evidence for each environment.'));append(releasesSection,releaseHeading);append(root,releasesSection);
      const list=element('div',undefined,'home-flow-list');append(releasesSection,list);
      for(const report of [...flowReports].sort((a,b)=>Number(b.flow.id==='desktop')-Number(a.flow.id==='desktop'))){
        const row=element('article',undefined,'home-flow-row'),name=element('div',undefined,'home-flow-name');append(name,element('h3',report.flow.name),homeLink('Open pipeline →',report.flow.id));append(row,name);
        for(const channel of ['canary','production'] as const){
          const state=report[channel],cell=element('div',undefined,'home-channel'),heading=element('div');append(heading,element('h3',channel==='canary'?'Staging':'Production'),element('span',state.label,'status '+(state.verified?'good':'warning')));append(cell,heading);
          if(state.devices.length)append(cell,element('p',state.devices.filter(d=>d.verified).length+' / '+state.devices.length+' devices verified'));
          if(state.reasons.length){const reasons=element('ul',undefined,'home-reasons');for(const reason of state.reasons)append(reasons,element('li',displayReason(reason)));append(cell,reasons);}
          append(row,cell);
        }
        append(list,row);
      }
      const devicesSection=element('section',undefined,'home-section'),devicesHeading=element('div',undefined,'home-section-heading');append(devicesHeading,element('h2','Managed device rollout'),element('p','Current request, observed revision and pre-deploy workflows.'));append(devicesSection,devicesHeading);append(root,devicesSection);
      for(const team of data.teams){
        const deployment=deploymentFor(team.channel),teamReports=reports.get(team.channel)||[];
        const panel=element('section',undefined,'home-team'),heading=element('div',undefined,'home-team-heading'),identity=element('div');
        append(identity,element('h3',team.name+' · '+(team.channel==='canary'?'Staging':'Production')),element('p',deployment?'Latest request · '+(deployment.sha?.slice(0,12)||deployment.releaseId||'Revision unknown')+' · '+deployment.state:'No deployment requested'+(latestBuild?' · Latest build '+latestBuild.sha?.slice(0,12):''),'mono'));append(heading,identity,homeLink('Review workflows →','desktop',team.channel));append(panel,heading);
        const labels=element('div',undefined,'home-device home-device-heading');for(const label of ['Device','Observed release','Workflow blockers','Action'])append(labels,element('span',label));append(panel,labels);
        for(const report of teamReports){
          const row=element('div',undefined,'home-device'),name=element('div'),release=element('div'),why=element('div');
          append(name,element('strong',report.device.name),element('small',report.device.platform==='mac'?'macOS':report.device.platform==='win'?'Windows':report.device.platform));
          append(release,element('span',report.status,'status '+(report.verified?'good':report.status==='Deploying'||report.status==='Queued'?'running':'warning')),element('small','Serving · '+report.serving,'mono'));
          if(report.target)append(release,element('small','Requested · '+report.target.slice(0,12),'mono'));
          append(release,element('small',report.healthSummary,'muted'));
          if(report.reasons.length){const reasons=element('ul',undefined,'home-reasons');for(const reason of report.reasons)append(reasons,element('li',displayReason(reason)));append(why,reasons);}else append(why,element('small',report.verified?'Fresh inventory, app health and release evidence match.':'Deployment is in progress.'));
          append(why,element('small','Cleanup · '+report.cleanup+' / Sanity · '+report.sanity,'muted'));
          const capacity=deviceCapacity(report.device.deviceId);
          if(capacity&&fresh(capacity.sampledAt)&&capacity.diskFreeBytes!==null&&capacity.diskFreeBytes<50e9)append(why,element('small',(capacity.diskFreeBytes/1e9).toFixed(1)+' GB free · Below 50 GB cleanup target. Deployment capacity is checked separately.','muted'));
          append(row,name,release,why,homeLink('Review device →','desktop',team.channel,report.device.deviceId));append(panel,row);
        }
        append(devicesSection,panel);
      }
      finishRender();return;
    }
    sourceRoot.removeAttribute('hidden');const back=element('a','← All pipelines','back') as HTMLAnchorElement;back.href='#';append(root,back);
    for(const flow of flows.filter(f=>f.id===selected)){
      const row=element('section',undefined,'flow');const heading=element('div',undefined,'flow-title');append(heading,element('h2',flow.name),element('span',flow.id==='desktop'?'Device canary → managed teams + customer installers':'Independent release flow'));append(row,heading);
      const stages=element('div',undefined,'stages');append(stages,sourceRoot);append(row,stages);append(root,row);
      for(const channel of ['canary','production'] as const){
        const policy=data.policies?.find(p=>p.flowId===flow.id&&p.channel===channel)||{flowId:flow.id,channel,revision:0,deployEnabled:false,rollbackEnabled:false,autoRollbackEnabled:false,steps:[],approvals:[]};
        const arrow=button('→',async()=>editTransition(policy,releases,data.teams.find(t=>t.channel===channel)!.devices,data));arrow.className='arrow '+(policy.deployEnabled?'enabled':'');arrow.setAttribute('aria-label',(channel==='canary'?'Source to Staging':'Staging to Production')+' transition — '+(policy.deployEnabled?'enabled':'disabled'));arrow.title='Enable / disable deploys and rollbacks';const connector=element('div',undefined,'connector');append(connector,arrow,element('small',policy.deployEnabled?'Enabled':'Disabled'));append(stages,connector);
        const stage=element('div',undefined,'stage '+(channel==='production'?'production':''));const stageHeading=element('div',undefined,'stage-heading');append(stageHeading,element('h3',channel==='canary'?'Staging':'Production'),element('small',policy.deployEnabled?'Deploys enabled':'Deploys disabled'));const deployment=data.jobs.find(j=>j.action===(channel==='canary'?'canary':'promote'));
        const failedWorkflow=deployment&&workflowSteps(deployment).some(j=>!deployment.workflowBypasses?.some(b=>b.workflowId===j.id)&&workflowFailed(j));
        if(failedWorkflow)append(stageHeading,element('span','Workflow failed','status failed'));
        append(stage,stageHeading);const cards=element('div',undefined,'resources');append(stage,cards);const stageColumn=element('div',undefined,'stage-column '+(channel==='production'?'production':''));append(stageColumn,stage);append(stages,stageColumn);
        for(const resource of flow.resources.filter(r=>r.stage===channel)){
          const card=element('article',undefined,'resource');append(cards,card);const top=element('div',undefined,'resource-top');append(top,element('h3',resource.name),element('span',resource.integration==='pending'?'Not connected':resource.integration==='local'?'Local':'No executions','status'));append(card,top,element('small',resource.provider));
          if(resource.url){const link=element('a',resource.url.replace('https://','')) as HTMLAnchorElement;link.href=resource.url;link.target='_blank';link.rel='noopener';const paragraph=element('p');append(paragraph,link);append(card,paragraph);}
          if(resource.integration==='desktop-runner'){
            const team=data.teams.find(t=>t.channel===channel)!;
            top.querySelector('.status')!.textContent=team.devices.length+(team.devices.length===1?' device':' devices');
            const stageJob=data.jobs.find(j=>j.action===(channel==='canary'?'canary':'promote'));
            if(stageJob?.blockingReason)append(card,element('p',stageJob.blockingReason,'gates'));
            if(stageJob){const badge=top.querySelector('.status')!;badge.textContent='Last deploy · '+stageJob.state;badge.className='status '+(stageJob.state==='succeeded'?'good':stageJob.state==='failed'?'failed':'running');append(card,element('p',(stageJob.sha||'').slice(0,12)+' · '+new Date(stageJob.updatedAt).toLocaleString(),'mono'));}
            if(channel==='canary'){const build=button('Build selected revision',async()=>command({action:'build',sha:select.value}));build.disabled=!source?.commits.length;build.className='primary';append(sourceRoot,build);}

            const disk=capacityCounts(team.devices.map(d=>d.deviceId));
            append(card,element('p',disk.low?disk.low+' device'+(disk.low===1?'':'s')+' below the 50 GB cleanup target'+(disk.unknown?' · '+disk.unknown+' unknown':''):disk.unknown?disk.unknown+' device'+(disk.unknown===1?'':'s')+' need fresh disk measurements':'All devices meet the 50 GB cleanup target',disk.low||disk.unknown?'device-issue':'capacity-summary'));
            const teamPanel=element('details',undefined,'team-panel') as HTMLDetailsElement;teamPanel.dataset.panel=flow.id+'-'+channel+'-team';teamPanel.open=expanded.has(teamPanel.dataset.panel);const teamSummary=element('summary');append(teamSummary,element('strong',team.name),element('span',team.devices.length+(team.devices.length===1?' device':' devices'),'status'));append(teamPanel,teamSummary);append(card,teamPanel);const teamBody=element('div',undefined,'team-body');append(teamPanel,teamBody);
            const target=deviceSelector(team.devices,channel+' deployment target');restoreSelection(target);append(teamBody,target);
            const candidate=document.createElement('select');candidate.setAttribute('aria-label',channel+' release candidate');
            for(const release of releases){const option=element('option',release.sha?.slice(0,12)||release.id) as HTMLOptionElement;option.value=release.id;append(candidate,option);}
            restoreSelection(candidate);
            const deploy=button(channel==='canary'?'Deploy':'Promote',async()=>{if(channel==='canary'||confirm('Promote this exact candidate to Demo Team?'))await command({action:channel==='canary'?'canary':'promote',releaseId:candidate.value,...(target.value?{deviceId:target.value}:{})});});
            const updateDeploy=()=>{deploy.disabled=!candidate.value||!policy.deployEnabled||channel==='production'&&!canaryVerified(candidate.value);};candidate.addEventListener('change',updateDeploy);updateDeploy();const controls=element('div',undefined,'deploy-controls');append(controls,candidate,deploy);append(teamBody,controls);
            for(const device of team.devices){const inv=data.inventory.find(i=>i.deviceId===device.deviceId);const observation=data.observations?.find(o=>o.deviceId===device.deviceId);const hasInventory=inv&&inv.observedAt!==null;const known=hasInventory&&fresh(inv.observedAt)&&(!observation||observation.status==='available');const d=element('div',undefined,'device');d.dataset.deviceId=device.deviceId;const title=element('div');const status=known?inv.liveRuntimeCount+(inv.liveRuntimeCount===1?' runtime':' runtimes'):observation?.status==='not-configured'?'Collector not configured':observation?.status==='unavailable'?'Inventory unavailable':hasInventory?'Inventory stale':'Not observed';append(title,element('strong',device.name),element('span',status,'status'));append(d,title,element('small',(device.platform==='mac'?'macOS':'Windows')+' · '+device.host));append(teamBody,d);
              const healthSamples=[inv&&'health' in inv?inv.health:undefined,observation?.health].filter((h):h is NonNullable<typeof h>=>!!h).sort((a,b)=>b.checkedAt-a.checkedAt);
              const health=healthSamples[0];const healthFresh=health&&fresh(health.checkedAt);
              append(d,element('p',healthFresh?'App '+health.state+' · Controller '+(health.supervisorReachable?'reachable':'unavailable')+' · Main '+(health.mainHealthy===null?'unknown':health.mainHealthy?'healthy':'failed')+' · Remote '+(health.remoteHealthy===null?'unknown':health.remoteHealthy?'healthy':'failed'):'Health unknown · '+(health?'Last sample '+new Date(health.checkedAt).toLocaleString():'No health sample received'),healthFresh&&health.state==='unhealthy'?'device-issue':'muted'));
              if(healthFresh&&health.state!=='healthy')append(d,element('small',health.reason.replace(/-/g,' ')));
              const storedMetrics=inv&&'computerMetrics' in inv?inv.computerMetrics:undefined;
              const observedMetrics=observation?.computerMetrics;
              const m=observedMetrics&&(!storedMetrics||observedMetrics.sampledAt>storedMetrics.sampledAt)?observedMetrics:storedMetrics;
              const bytes=(n:number|null)=>n===null?'Unavailable':(n/1e9).toFixed(1)+' GB';
              const capacity=element('section',undefined,'capacity');capacity.setAttribute('aria-label',device.name+' computer capacity');append(d,capacity);
              if(m){
                const isFresh=fresh(m.sampledAt);const low=m.diskFreeBytes!==null&&m.diskFreeBytes<50e9;
                const header=element('div',undefined,'capacity-header');append(header,element('span','Guest computer'),element('span',(isFresh?'Sampled ':'Stale · ')+new Date(m.sampledAt).toLocaleTimeString()));append(capacity,header);
                const grid=element('dl',undefined,'capacity-grid');append(capacity,grid);
                const metric=(label:string,value:string,detail?:string)=>{const cell=element('div');append(cell,element('dt',label));const body=element('dd',value);if(detail)append(body,element('small',detail));append(cell,body);append(grid,cell);};
                metric('Disk free',bytes(m.diskFreeBytes),bytes(m.diskTotalBytes)+' total');
                if(m.diskFreeBytes!==null&&m.diskTotalBytes!==null&&m.diskTotalBytes>0){const meter=element('div',undefined,'disk-meter '+(low?'warning':''));meter.setAttribute('aria-hidden','true');const fill=element('span');fill.style.width=Math.max(0,Math.min(100,100*m.diskFreeBytes/m.diskTotalBytes))+'%';append(meter,fill);append(grid.firstElementChild!,meter);}metric('RAM free',bytes(m.memoryFreeBytes),bytes(m.memoryTotalBytes)+' total');
                metric('CPU',m.cpuPercent===undefined||m.cpuPercent===null?'Not sampled':m.cpuPercent.toFixed(0)+'%',m.cpuCount+' logical CPUs');metric('Load · 1 minute',m.load1===null?'Unavailable':m.load1.toFixed(2));metric('TCP sockets',m.socketCount===null?'Unavailable':String(m.socketCount));
                append(capacity,element('p',!isFresh?'Capacity is stale. Refresh before judging deployment readiness.':m.diskFreeBytes===null?'Free disk unavailable · Fresh capacity is required.':low?'Below 50 GB cleanup target · '+bytes(50e9-m.diskFreeBytes)+' shortfall. Deployment capacity is checked separately.':'50 GB cleanup target met. Deployment capacity is checked separately.',low||!isFresh?'capacity-issue':'muted'));
              }else append(capacity,element('p','Capacity unavailable · Fresh capacity is required.','muted'));

              const reasons:Record<string,string>={'inventory-endpoint-missing':'Supervisor inventory endpoint is missing. The running controller needs an update.','host-key-rejected':'Registered host key verification failed.','ssh-authentication-failed':'SSH authentication failed.','device-identity-mismatch':'Device identity verification failed.','transport-timeout':'Device inventory probe timed out.','guest-control-failed':'Guest supervisor could not be inspected.','collector-not-configured':'This device has no collector connection. No health or runtime count is assumed.'};
              if(observation&&observation.reason!=='none')append(d,element('p',reasons[observation.reason]+' Last attempt '+new Date(observation.checkedAt).toLocaleString()+'.','device-issue'));
              if(hasInventory)append(d,element('small',(known?'Observed ':'Last successful inventory ')+new Date(inv.observedAt).toLocaleString()+(!known?' · These revisions and counts may have changed.':'')));
              else append(d,element('small','No successful inventory received.'));

              const runtimes=element('div',undefined,'runtime-list');append(d,runtimes);
              if(hasInventory&&'generations' in inv){
                for(const generation of inv.generations.filter(g=>g.live||g.rollbackAvailable)){
                  const runtime=element('div',undefined,'runtime-row');const identity=element('div');append(identity,element('strong',generation.gitCommit?.slice(0,12)||'Revision unknown','mono'),element('small',(generation.id===inv.activeGenerationId?'Serving':generation.live?'Running · '+generation.status:'Retained for rollback')+' · PID '+(generation.pid||'none')));append(runtime,identity);
                  if(generation.rollbackAvailable&&generation.id!==inv.activeGenerationId){const rollback=button('Rollback',async()=>command({action:'rollback',deviceId:device.deviceId,generationId:generation.id,expectedActiveGenerationId:inv.activeGenerationId}));rollback.disabled=!policy.rollbackEnabled||!known;rollback.title=policy.rollbackEnabled?'Restore this revision; let current work drain':'Enable rollbacks using the transition arrow';append(runtime,rollback);const force=button('Stop current',async()=>{if(confirm('Rollback to this revision and stop current active work?'))await command({action:'rollback',deviceId:device.deviceId,generationId:generation.id,expectedActiveGenerationId:inv.activeGenerationId,force:true});});force.disabled=!policy.rollbackEnabled||!known;force.title='Rollback and terminate the displaced runtime';append(runtime,force);}
                  append(runtimes,runtime);
                }
                if(inv.liveRuntimeCount>1)append(runtimes,element('p',inv.liveRuntimeCount+' runtime generations observed · Older revisions may be draining active work. Inspect statuses before stopping them.','device-issue'));
                if(inv.untrackedRuntimeCount)append(runtimes,element('p',inv.untrackedRuntimeCount+' untracked runtime roots · Requires inspection','gates'));
                if(!inv.generations.some(g=>g.rollbackAvailable&&g.id!==inv.activeGenerationId))append(d,element('small','No retained rollback revision'));
              }else{append(runtimes,element('small','Refresh inventory to inspect runtime revisions.'));}
              const diagnostic=element('details',undefined,'device-diagnostics');diagnostic.dataset.panel=device.deviceId+'-diagnostics';diagnostic.open=expanded.has(diagnostic.dataset.panel);append(diagnostic,element('summary','Runtime & recent deployment details'));
              if(hasInventory&&'generations' in inv){append(diagnostic,element('p','Supervisor PID '+inv.supervisorPid+' · Active generation '+(inv.activeGenerationId||'none')+' · '+inv.liveRuntimeCount+' observed runtime roots · '+inv.untrackedRuntimeCount+' untracked','mono'));for(const g of inv.generations)append(diagnostic,element('p',g.id+' · '+g.status+' · '+(g.live?'running':'stopped')+' · PID '+(g.pid||'none')+' · '+(g.gitCommit||'revision unavailable')+(g.rollbackAvailable?' · rollback retained':''),'mono'));}
              const jobs=data.jobs.filter(j=>j.deviceIds.includes(device.deviceId)).slice(0,5);
              for(const job of jobs)append(diagnostic,element('p',job.action+' · '+job.state+' · '+new Date(job.updatedAt).toLocaleString()+' · '+(job.sha?.slice(0,12)||job.releaseId||job.id)+(job.error?' · '+job.error:'')+(job.blockingReason?' · '+job.blockingReason:''),'device-issue'));
              if(!jobs.length)append(diagnostic,element('p','No deployment jobs recorded by this pipeline. CLI releases are not included in this history.'));
              append(d,diagnostic);

            }
            if(policy.steps.length){const gates=element('div',undefined,'gates');for(const step of policy.steps){append(gates,element('p',step.type==='not-before'?'Hold until '+new Date(step.notBefore).toLocaleString():step.label+' · Manual QA'));}append(card,gates);}
            append(teamBody,button('Refresh devices',async()=>command({action:'inventory',channel})));
          }else{append(card,element('p',resource.note));if(resource.integration==='pending'){const action=button('Deploy',async()=>{});action.disabled=true;append(card,action);}}

        }
      }
      for(const channel of ['canary','production'] as const){
        const policy=data.policies?.find(p=>p.flowId===flow.id&&p.channel===channel)||{flowId:flow.id,channel,revision:0,deployEnabled:false,rollbackEnabled:false,autoRollbackEnabled:false,steps:[],approvals:[]};
        const stageLabel=channel==='canary'?'Staging':'Production';
        const workflows=element('section',undefined,'workflows '+channel);workflows.setAttribute('aria-label',stageLabel+' workflows');const workflowStage=stages.querySelector(channel==='canary'?'.stage:not(.production)':'.stage.production')!;workflowStage.parentNode!.insertBefore(workflows,workflowStage.nextSibling);
        const workflowHeading=element('div',undefined,'workflow-heading');append(workflowHeading,element('h3','Workflows'));append(workflows,workflowHeading);
        const addRow=(title:string,detail:string,action:HTMLButtonElement)=>{const line=element('div',undefined,'workflow-row');const panel=element('details',undefined,'workflow-panel') as HTMLDetailsElement;panel.dataset.panel=flow.id+'-'+channel+'-'+title;panel.open=expanded.has(panel.dataset.panel);append(panel,element('summary',title));const description=element('div');append(description,element('p',detail,'muted'));append(panel,description);append(line,panel,action);append(workflows,line);return description;};
        const deployment=data.jobs.find(j=>j.action===(channel==='canary'?'canary':'promote'));
        const children=workflowSteps(deployment);
        if(flow.id==='desktop')append(workflowHeading,element('small',deployment?.state==='queued'?'Automatic · Deployment waits for every workflow':'Run automatically before deployment'));
        const showGate=(description:HTMLElement,action:string)=>{
          const group=children.filter(j=>j.action===action);const bypassed=(j:Job)=>deployment?.workflowBypasses?.some(b=>b.workflowId===j.id);
          const failed=group.some(j=>!bypassed(j)&&workflowFailed(j));
          const passed=group.length>0&&group.every(j=>bypassed(j)||j.state==='succeeded'&&(j.action!=='maintenance'||j.deviceIds.every(id=>cleanupCompleted(j,id))));
          if(group.length){const summary=description.parentElement?.querySelector('summary');if(summary)append(summary,element('span',failed?'Failed':passed?(group.some(bypassed)?'Bypassed':'Success'):'Pending','status '+(failed?'failed':passed?'good':'')));}
          for(const job of group){
          const name=data.teams.flatMap(t=>t.devices).find(d=>d.deviceId===job.deviceIds[0])?.name||job.deviceIds[0];const completion=job.maintenanceCompletion?.[job.deviceIds[0]];
          const bypass=deployment?.workflowBypasses?.find(b=>b.workflowId===job.id);const failed=workflowFailed(job);
          const state=bypass?'Bypassed':completion?cleanupLabel(job,job.deviceIds[0]):job.action==='maintenance'&&job.state==='succeeded'?'Task requested':job.state;
          const line=element('div',undefined,'workflow-row');append(line,element('span',name+' · '+state,failed&&!bypass?'device-issue':'muted'));append(description,line);
          if(bypass)append(description,element('small',bypass.actor+' · '+bypass.reason));
          if(failed&&!bypass&&deployment?.state==='queued')append(line,button('Retry',async()=>{
            await control({action:'retry-workflow',flowId:'desktop',channel,expectedRevision:deployment.workflowPolicyRevision??policy.revision,deploymentId:deployment.id,workflowId:job.id,reason:'Retry requested from Pipeline'});
          }),button('Bypass failure',async()=>{
            const reason=prompt('Reason for bypassing '+name+' '+action+' failure:');if(!reason?.trim())return;
            await control({action:'bypass-workflow',flowId:'desktop',channel,expectedRevision:deployment.workflowPolicyRevision??policy.revision,deploymentId:deployment.id,workflowId:job.id,reason:reason.trim()});
          }));
        }};
        const latest=data.jobs.find(j=>j.action==='sanity'&&j.channel===channel);
        const run=button('Run',async()=>{const failed=children.filter(j=>j.action==='sanity'&&j.state==='failed'&&!deployment?.workflowBypasses?.some(b=>b.workflowId===j.id));if(deployment?.state==='queued'&&failed.length){for(const step of failed)await control({action:'retry-workflow',flowId:'desktop',channel,expectedRevision:deployment.workflowPolicyRevision??policy.revision,deploymentId:deployment.id,workflowId:step.id,reason:'Retry requested from Pipeline'});}else await command({action:'sanity',channel});});run.disabled=flow.id!=='desktop'||deployment?.state==='queued'&&children.some(j=>j.action==='sanity')&&!children.some(j=>j.action==='sanity'&&j.state==='failed');
        const sanityDescription=addRow('Runtime sanity check',flow.id==='desktop'?'Identity, serving revision & runtime health · '+(latest?latest.state+' · '+new Date(latest.updatedAt).toLocaleString():'Not run'):'Resource health check · Adapter not connected',run);showGate(sanityDescription,'sanity');

        if(flow.id==='desktop'){
          const devices=data.teams.find(t=>t.channel===channel)!.devices;
          const cleanupTarget=document.createElement('select');cleanupTarget.setAttribute('aria-label',stageLabel+' cleanup device');
          for(const device of devices){const option=element('option',device.name) as HTMLOptionElement;option.value=device.deviceId;append(cleanupTarget,option);}
          restoreSelection(cleanupTarget);
          const cleanupRun=button('Run',async()=>{const step=children.find(j=>j.action==='maintenance'&&j.deviceIds.includes(cleanupTarget.value));if(deployment?.state==='queued'&&step&&workflowFailed(step))await control({action:'retry-workflow',flowId:'desktop',channel,expectedRevision:deployment.workflowPolicyRevision??policy.revision,deploymentId:deployment.id,workflowId:step.id,reason:'Retry requested from Pipeline'});else await command({action:'maintenance',channel,deviceId:cleanupTarget.value});});
          const cleanup=addRow('Device cleanup','Reclaim verified obsolete installs and worktrees · Keep active work and rollback revisions · Target 50 GB free',cleanupRun);append(cleanup,cleanupTarget);showGate(cleanup,'maintenance');
          const updateCleanup=()=>{cleanup.querySelectorAll('.cleanup-request').forEach(n=>n.remove());const job=data.jobs.find(j=>j.action==='maintenance'&&j.deviceIds.includes(cleanupTarget.value));if(!job)return;const receipt=job.maintenance?.[cleanupTarget.value];const outcome=job.maintenanceCompletion?.[cleanupTarget.value];cleanupRun.disabled=['queued','running'].includes(job.state)||!!receipt&&(!outcome||outcome.state==='pending');cleanupRun.title=cleanupRun.disabled?'Waiting for the existing cleanup workflow':'Run or retry this device cleanup';append(cleanup,element('p',receipt?(job.maintenanceCompletion?.[cleanupTarget.value]?'Cleanup · '+cleanupLabel(job,cleanupTarget.value):'Task requested · '+new Date(receipt.requestedAt).toLocaleString()+' · Waiting for actual device completion.'):'Request '+job.state+(job.error?' · '+job.error:''),'cleanup-request'));if(receipt)append(cleanup,element('p','Task '+receipt.taskId+' · Run '+receipt.runId,'cleanup-request mono'));};cleanupTarget.addEventListener('change',updateCleanup);updateCleanup();
        }

        const releaseSelect=document.createElement('select');releaseSelect.className='workflow-release';releaseSelect.setAttribute('aria-label',stageLabel+' workflow release');for(const release of releases){const option=document.createElement('option');option.value=release.id;option.textContent=release.sha?.slice(0,12)||release.id;append(releaseSelect,option);}
        restoreSelection(releaseSelect);
        if(policy.steps.some(step=>step.type==='manual-qa')){const releaseRow=element('div',undefined,'workflow-row');append(releaseRow,element('strong','Release for QA'),releaseSelect);append(workflows,releaseRow);}
        for(const step of policy.steps){
          if(step.type==='not-before'){const check=button('Run',async()=>{await refresh();message.textContent=Date.now()<step.notBefore?'Waiting until '+new Date(step.notBefore).toLocaleString():'Release window is open';});addRow(step.label,(Date.now()<step.notBefore?'Waiting until ':'Satisfied · ')+new Date(step.notBefore).toLocaleString(),check);}
          else{const finish=button('Complete step',async()=>control({action:'complete-step',flowId:flow.id,channel,expectedRevision:policy.revision,releaseId:releaseSelect.value,stepId:step.id}));const description=addRow(step.label,'',finish);const status=description.querySelector('p')!;const update=()=>{const complete=policy.approvals.some(a=>a.releaseId===releaseSelect.value&&a.stepId===step.id);status.textContent=complete?'Completed for selected release':'Awaiting manual QA verification';finish.disabled=flow.id!=='desktop'||!releaseSelect.value||complete;};releaseSelect.addEventListener('change',update);update();}
        }
        addRow('Release gates',policy.steps.length+' configured steps · Deploys '+(policy.deployEnabled?'enabled':'disabled')+' · Rollbacks '+(policy.rollbackEnabled?'enabled':'disabled'),button('Configure',async()=>editTransition(policy,releases,data.teams.find(t=>t.channel===channel)!.devices,data)));
      }
    }
    const history=document.querySelector<HTMLDetailsElement>('#history')!;const historyWasOpen=history.open;const openJobs=new Set(Array.from(history.querySelectorAll<HTMLDetailsElement>('details[open]')).map(d=>d.dataset.jobId));history.replaceChildren(element('summary','Recent desktop executions'));history.open=historyWasOpen;
    for(const job of data.jobs){
      const execution=element('details',undefined,'resource');execution.dataset.jobId=job.id;(execution as HTMLDetailsElement).open=openJobs.has(job.id);append(execution,element('summary',job.action+' · '+(job.action==='maintenance'&&job.state==='succeeded'?'Task requested':job.state)+' · '+new Date(job.createdAt).toLocaleString()));
      append(execution,element('p','Requested revision: '+(job.sha||'Not applicable')+' · Operator: '+job.actor,'mono'),element('p','Job: '+job.id,'mono'));
      if(job.state==='uncertain'&&['build','canary','promote','rollback','permission-reset'].includes(job.action)){
        const reconcile=button('Reconcile device outcomes',async()=>{await command({action:'reconcile',targetJobId:job.id,expectedUpdatedAt:job.updatedAt});});
        if(job.action!=='build'&&job.deviceIds.every(id=>data.teams.find(t=>t.channel==='canary')!.devices.some(d=>d.deviceId===id))){const verify=button('Verify legacy Squad controllers',async()=>{await command({action:'reconcile',targetJobId:job.id,expectedUpdatedAt:job.updatedAt,verifyLegacyController:true});});verify.disabled=!data.policies?.find(p=>p.flowId==='desktop'&&p.channel==='canary')?.deployEnabled;append(execution,verify,element('p','Guarded controller adoption checks manifests, live generation health and idle ownership. Keeps the serving runtime, publisher and sessions; refuses incompatible or busy controllers.'));}
        reconcile.disabled=data.jobs.some(j=>j.action==='reconcile'&&j.targetJobId===job.id&&['queued','running'].includes(j.state));append(execution,reconcile,element('p','Read-only checks. Ownership stays quarantined while any operation or device outcome is unknown.'));
      }
      if(job.reconciledDeviceIds?.length)append(execution,element('p','Ownership released for: '+job.reconciledDeviceIds.map(id=>data.teams.flatMap(t=>t.devices).find(d=>d.deviceId===id)?.name||id).join(', ')+' · Remaining devices stay quarantined until verified.','gates'));
      if(job.reconciliation){append(execution,element('p','Reconciliation: '+job.reconciliation.outcome+' · Runner '+job.reconciliation.runnerState+' · '+new Date(job.reconciliation.checkedAt).toLocaleString(),'gates'));for(const r of job.reconciliation.devices)append(execution,element('p',r.deviceId+' · '+r.operationState+' · '+r.reason,'mono'));}
      if(job.error||job.blockingReason)append(execution,element('p',job.error||job.blockingReason,'gates'));
      if(job.build){append(execution,element('p','Payloads: '+Object.entries(job.build.modes).map(([platform,mode])=>platform+' '+mode).join(', '),'mono'),element('p','Changed packages: '+(job.build.packages.map(p=>p.name).join(', ')||'None'),'mono'),element('p','Sealed receipt: '+job.build.receiptDigest,'mono'));}
      for(const id of job.action==='build'?[]:job.deviceIds){const result=job.results?.[id];const device=data.teams.flatMap(t=>t.devices).find(d=>d.deviceId===id);const active=result?.generations.find(g=>g.id===result.activeGenerationId);append(execution,element('p',(device?.name||id)+' · '+(result?result.liveRuntimeCount+(result.liveRuntimeCount===1?' runtime · Serving ':' runtimes · Serving ')+(active?.gitCommit||'Unknown')+' · Generation '+(result.activeGenerationId||'Unknown')+(result.operationEvidence?' · Operation proof: '+result.operationEvidence:''):'No device result recorded'),'mono'));}
      append(history,execution);
    }
    finishRender();
  }
  type Policy=components['schemas']['PipelinePolicy'];
  type Job=components['schemas']['PipelineJob'];
  async function control(body:Record<string,unknown>){await api('control',{...body,requestId:crypto.randomUUID()});await refresh();}
  function deviceSelector(devices:Array<{deviceId:string;name:string}>,label:string){const select=document.createElement('select');select.setAttribute('aria-label',label);const all=document.createElement('option');all.value='';all.textContent='Entire team';append(select,all);for(const device of devices){const option=document.createElement('option');option.value=device.deviceId;option.textContent=device.name;append(select,option);}return select;}
  async function editTransition(policy:Policy,releases:Job[],devices:Array<{deviceId:string;name:string}>,snapshot:components['schemas']['PipelineSnapshot']){
    document.querySelector('dialog')?.remove();const dialog=document.createElement('dialog');const content=element('div',undefined,'dialog-content');append(dialog,content);append(document.body,dialog);
    append(content,element('p',undefined,'dialog-error'));
    append(content,element('h2',(policy.channel==='canary'?'Staging':'Production')+' transition'),element('p','Deploys and rollbacks are separate switches. Workflow approvals apply to one immutable release.','muted'));
    const toggle=(text:string,checked:boolean)=>{const label=element('label');const input=document.createElement('input');input.type='checkbox';input.checked=checked;append(label,input,document.createTextNode(text));append(content,label);return input;};
    const deploy=toggle('Enable deployments',policy.deployEnabled);const rollback=toggle('Enable rollbacks',policy.rollbackEnabled);const automatic=toggle('Automatically roll back a confirmed failed deployment',policy.autoRollbackEnabled??false);
    append(content,element('p','Requires two fresh failed app-health samples after a Pipeline deployment, an idle supervisor and a retained prior revision. The prior revision must pass native health checks before traffic changes. Active work drains normally.','muted'));
    append(content,element('h3','Programmable workflow'));
    const editor=document.createElement('textarea');editor.setAttribute('aria-label','Workflow steps JSON');editor.rows=8;editor.value=JSON.stringify(policy.steps,null,2);append(content,editor);
    const time=document.createElement('input');time.type='datetime-local';time.setAttribute('aria-label','Deployment not before time');append(content,time);
    append(content,button('Add time gate',async()=>{const timestamp=new Date(time.value).getTime();if(!Number.isFinite(timestamp))throw Error('Choose a local date and time');const steps=JSON.parse(editor.value);steps.push({id:'time-'+crypto.randomUUID(),type:'not-before',label:'Release window',notBefore:timestamp});editor.value=JSON.stringify(steps,null,2);}),button('Add manual QA',async()=>{const steps=JSON.parse(editor.value);steps.push({id:'qa-'+crypto.randomUUID(),type:'manual-qa',label:'Verify release QA'});editor.value=JSON.stringify(steps,null,2);}));
    const footer=element('div',undefined,'dialog-footer');append(footer,button('Save transition',async()=>{await control({action:'configure',flowId:policy.flowId,channel:policy.channel,expectedRevision:policy.revision,deployEnabled:deploy.checked,rollbackEnabled:rollback.checked,autoRollbackEnabled:automatic.checked,steps:JSON.parse(editor.value)});dialog.close();dialog.remove();}),button('Close',async()=>{dialog.close();dialog.remove();}));append(content,footer);
    if(policy.flowId==='desktop'){
      const target=deviceSelector(devices,'Workflow deployment target');append(content,target);
      const destination=element('section');destination.setAttribute('aria-label','Next environment capacity and workflows');append(content,destination);
      const renderDestination=()=>{
        destination.replaceChildren(element('h3','Next environment · '+(policy.channel==='canary'?'Staging':'Production')));
        append(destination,element('p','Every selected device runs cleanup and runtime sanity before deployment. Pending or failed workflows keep this transition waiting.','muted'));
        for(const device of devices.filter(d=>!target.value||d.deviceId===target.value)){
          const card=element('section',undefined,'capacity');card.setAttribute('aria-label',device.name+' next environment disk space');append(destination,card);append(card,element('strong',device.name));
          const inv=snapshot.inventory.find(i=>i.deviceId===device.deviceId),observation=snapshot.observations?.find(o=>o.deviceId===device.deviceId);
          const stored=inv&&'computerMetrics' in inv?inv.computerMetrics:undefined,observed=observation?.computerMetrics;
          const metrics=observed&&(!stored||observed.sampledAt>stored.sampledAt)?observed:stored;
          const fresh=!!metrics&&Date.now()>=metrics.sampledAt&&Date.now()-metrics.sampledAt<120000;
          const free=metrics?.diskFreeBytes;
          append(card,element('p','Disk free · '+(free===null||free===undefined?'Unavailable':(free/1e9).toFixed(1)+' GB')+(metrics?' · '+(fresh?'Sampled ':'Stale · ')+new Date(metrics.sampledAt).toLocaleString():'')));
          append(card,element('p',!fresh||free===null||free===undefined?'Fresh capacity required before deployment.':free<50e9?'Below 50 GB cleanup target · '+((50e9-free)/1e9).toFixed(1)+' GB shortfall. Deployment capacity is checked separately.':'50 GB cleanup target met. Deployment capacity is checked separately.',!fresh||free===null||free===undefined||free<50e9?'capacity-issue':'muted'));
          const job=snapshot.jobs.find(j=>j.action==='maintenance'&&j.deviceIds.includes(device.deviceId));
          const receipt=job?.maintenance?.[device.deviceId],completion=job?.maintenanceCompletion?.[device.deviceId];
          append(card,element('p','Cleanup · '+(completion&&job?cleanupLabel(job,device.deviceId):receipt?'Waiting for device completion':job?job.state:'Not run'),'muted'));
          if(receipt)append(card,element('small','Requested '+new Date(receipt.requestedAt).toLocaleString()+' · '+(completion?'Checked '+new Date(completion.checkedAt).toLocaleString():'Completion not received')));
          const cleanup=button('Clean '+device.name,async()=>{await command({action:'maintenance',channel:policy.channel,deviceId:device.deviceId});snapshot=await api('snapshot') as components['schemas']['PipelineSnapshot'];renderDestination();});
          cleanup.disabled=!!job&&(['queued','running'].includes(job.state)||!!receipt&&(!completion||completion.state==='pending'));
          if(cleanup.disabled)cleanup.title='Waiting for the existing cleanup workflow';append(card,cleanup);
        }
      };
      target.addEventListener('change',renderDestination);renderDestination();
      append(content,button('Refresh next environment',async()=>{snapshot=await api('snapshot') as components['schemas']['PipelineSnapshot'];renderDestination();}));
      const select=document.createElement('select');select.setAttribute('aria-label','Release for workflow');for(const r of releases){const option=document.createElement('option');option.value=r.id;option.textContent=r.sha?.slice(0,12)||r.id;append(select,option);}append(content,element('h3','Release actions'),select);
      for(const step of policy.steps.filter(s=>s.type==='manual-qa')){const completed=policy.approvals.some(a=>a.releaseId===select.value&&a.stepId===step.id);const finish=button('Complete: '+step.label,async()=>{await control({action:'complete-step',flowId:policy.flowId,channel:policy.channel,expectedRevision:policy.revision,releaseId:select.value,stepId:step.id});dialog.close();dialog.remove();});finish.disabled=!select.value;append(content,finish,element('small',completed?'Completed for selected release':'Awaiting manual completion'));}
      const dispatch=button(policy.channel==='canary'?'Deploy to Staging':'Promote to Production',async()=>{if(!select.value)throw Error('Build a candidate first');if(confirm('Request this exact release through the configured transition?')){await command({action:policy.channel==='canary'?'canary':'promote',releaseId:select.value,...(target.value?{deviceId:target.value}:{})});dialog.close();dialog.remove();}});dispatch.disabled=!policy.deployEnabled||!select.value;dispatch.className='primary';append(content,dispatch);
    }else append(content,element('p','This resource release adapter is not connected. Enabling its policy does not publish it.','muted'));
    dialog.showModal();
  }
  let pollTimer:ReturnType<typeof setTimeout>|undefined;
  const canPoll=()=>!document.hidden&&!document.querySelector('dialog[open]');
  const showError=(error:unknown)=>{refreshError=error instanceof Error?error.message:'Request failed';message.textContent=refreshError;};
  const schedule=()=>{clearTimeout(pollTimer);if(!document.hidden)pollTimer=setTimeout(poll,30000);};
  const poll=async()=>{try{if(canPoll())await refresh();}catch(error){showError(error);}finally{schedule();}};
  document.addEventListener('visibilitychange',()=>{clearTimeout(pollTimer);if(!document.hidden)void poll();});
  window.addEventListener('hashchange',()=>refresh().catch(showError));
  window.addEventListener('pagehide',()=>clearTimeout(pollTimer));
  append(document.querySelector('#refresh')!,button('Refresh',()=>refresh(true)));
  void poll();
}
export function pipelineShell(nonce:string){
  const specs=GENERATED_PUBLIC_API_ROUTE_SPECS;const external=(key:keyof typeof specs)=>(specs[key].target==='api'?'/api':'')+specs[key].pathTemplate;
  const routes={snapshot:external('/pipeline'),commits:external('/pipeline/commits'),command:external('/pipeline/commands'),control:external('/pipeline/controls')};
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Aglit Pipelines</title><style nonce="${nonce}">${style}</style></head><body><main><header><div><div class="eyebrow">Aglit / Release operations</div><h1>Pipelines</h1><p class="muted">Manage cleanup, checks and release workflows.</p></div><div class="refresh-tools"><span id="sync-state" class="sync-state" role="status">Connecting…</span><div id="refresh"></div></div></header><p id="message" role="status"></p><section id="overview" class="overview" aria-label="Managed device overview"></section><div id="source" class="source" hidden></div><div id="flows"></div><details id="history" hidden></details></main><script nonce="${nonce}">window.pipelineRoutes=${JSON.stringify(routes)};const __name=(target,value)=>Object.defineProperty(target,"name",{value,configurable:true});(${browser.toString()})(${pipelineCleanupCompleted.toString()});</script></body></html>`;
}
