import { GENERATED_PUBLIC_API_ROUTE_SPECS } from '@aglit-ai/public-api-client';
import type { components } from '@aglit-ai/types/generated/public-api-types';
import { pipelineCleanupCompleted } from './pipeline-contract';
const style = `
:root{color-scheme:light;--ink:#181818;--muted:#606060;--line:#e3e3e3;--accent:#222222;--soft:#fafafa}
*{box-sizing:border-box}body{margin:0;background:var(--soft);color:var(--ink);font:13px -apple-system,BlinkMacSystemFont,Segoe UI,sans-serif}main{max-width:1520px;margin:auto;padding:32px}header{display:flex;align-items:center;justify-content:space-between;gap:24px;margin-bottom:24px}h1{font-size:28px;letter-spacing:-.8px;margin:7px 0}h2{font-size:18px;margin:0}h3{font-size:13px;margin:0}p{line-height:1.55}small,.muted{font-size:12px;color:var(--muted)}a{color:var(--accent);text-decoration:none}a:hover{text-decoration:underline}button,select,input{max-width:100%;font:inherit;border:1px solid #cfcfcf;background:#fff;color:var(--ink);border-radius:8px;padding:8px 11px;min-height:36px}button{cursor:pointer;margin:4px 5px 4px 0;font-weight:550}button:hover{background:#f5f5f5;border-color:#a0a0a0}button:disabled{color:#737373;background:#f5f5f5;border-color:var(--line);cursor:default;opacity:.8}button.primary{background:var(--accent);color:white;border-color:var(--accent)}button.primary:hover{background:#111111}button.primary:disabled{background:#e5e5e5;color:#737373;border-color:var(--line)}:focus-visible{outline:3px solid #555555;outline-offset:3px}summary{cursor:pointer}summary:hover{color:var(--accent)}[hidden]{display:none!important}.eyebrow{font-size:10px;letter-spacing:1.5px;font-weight:700;text-transform:uppercase;color:var(--accent)}header p{margin:0}.refresh-tools{display:flex;align-items:center;gap:12px;flex-wrap:wrap;justify-content:flex-end}.sync-state{font-size:11px;color:var(--muted)}.sync-state[data-state=error]{color:#222;font-weight:600}.mono{font:11px ui-monospace,SFMono-Regular,monospace;overflow-wrap:anywhere}.back{display:inline-block;margin:4px 0 20px;font-size:12px}.flow{margin:0 0 28px}.flow-title{display:none}.stages{display:flex;flex-direction:column;gap:12px;align-items:stretch;max-width:960px;margin:0 auto}.source{grid-column:1;grid-row:1;background:#fff;border:1px solid #e3e3e3;border-radius:12px;padding:20px}.source h3{line-height:1.5;margin-top:10px;font-size:16px}.source>small{letter-spacing:1.2px;font-weight:600;font-size:10px;color:var(--accent)}.source p{font-size:12px;color:var(--muted)}.source select{width:100%;font-size:11px;margin:4px 0 12px}.source .primary{width:100%;margin:0}.connector{text-align:center;padding:0}.connector small{display:block;font-size:10px;margin-top:6px}.arrow{transform:rotate(90deg);border:1px solid #d0d0d0;width:32px;height:32px;min-height:32px;font-size:19px;padding:0;border-radius:50%;margin:0;background:#fff;color:var(--muted)}.arrow.enabled{color:var(--accent);border-color:#666666;background:#f5f5f5}.stage-column{grid-column:3;grid-row:1;min-width:0}.stage-column.production{grid-column:5}.stage{background:#fff;border:1px solid var(--line);border-radius:12px;overflow:hidden}.stage-heading{padding:18px;display:flex;justify-content:space-between;align-items:center;gap:8px;flex-wrap:wrap;border-bottom:1px solid var(--line);background:#fafafa}.stage-heading h3{font-size:15px;letter-spacing:-.2px}.stage-heading small{font-size:11px}.resources{padding:0 18px}.resource{padding:18px 0;border-bottom:1px solid var(--line)}.resource:last-child{border:0}.resource-top{display:flex;justify-content:space-between;align-items:center;gap:8px;flex-wrap:wrap;margin-bottom:5px}.resource p{font-size:12px;color:var(--muted);margin:9px 0}.status{display:inline-block;white-space:nowrap;font-size:10px;font-weight:550;color:#555555;background:#f2f2f2;padding:4px 7px;border-radius:5px}.status.good{color:#444444;background:#f2f2f2}.status.running{color:#333333;background:#eeeeee}.status.failed,.status.warning{color:#fff;background:#333;font-weight:650}.device{border-top:1px solid var(--line);scroll-margin-top:20px}.device>summary{display:flex;align-items:center;gap:12px;min-height:48px;padding:12px 0;list-style:none}.device>summary strong{flex:1}.device>summary:hover{background:#fafafa}.device>summary:before{content:"›";font-size:22px;line-height:1;width:20px;text-align:center}.device[open]>summary:before{transform:rotate(90deg)}.device-body{padding:0 0 18px}.device-body>small{font-size:11px;display:block;margin-top:5px;overflow-wrap:anywhere}.capacity{margin:12px 0;background:#fafafa;border:1px solid var(--line);border-radius:9px;padding:12px}.capacity-header{display:flex;justify-content:space-between;gap:8px;font-size:10px;color:var(--muted)}.capacity-grid{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:14px 16px;margin:14px 0 0}.capacity-grid dt{font-size:9px;text-transform:uppercase;letter-spacing:.6px;color:var(--muted)}.capacity-grid dd{margin:4px 0 0;font-size:15px;font-weight:550;font-variant-numeric:tabular-nums}.capacity-grid dd small{display:block;font-size:10px;font-weight:400;margin-top:3px}.capacity-issue{border-top:1px solid #cccccc;margin:12px 0 0;padding-top:10px;font-size:11px;color:#444444!important}.capacity-summary{margin-top:12px;font-size:11px;color:var(--muted)}.disk-meter{height:5px;border-radius:3px;background:#e5e5e5;overflow:hidden;margin-top:12px}.disk-meter span{display:block;height:100%;background:#777777}.disk-meter.warning span{background:#333333}.device .status{font-size:10px}.device .runtime-list:has(>small){margin-top:3px}.device .runtime-list>small{font-size:11px;color:var(--muted)}.device strong{font-size:12px}.device-issue{font-size:11px;line-height:1.55;color:#444444!important;margin:8px 0}.device-diagnostics{border-top:1px solid var(--line);margin-top:12px;padding-top:12px;font-size:11px}.device-diagnostics h3{font-size:11px;color:var(--muted)}.runtime-list{margin-top:8px}.runtime-row{display:flex;align-items:center;flex-wrap:wrap;gap:6px;padding:8px 0}.runtime-row>div{flex:1;min-width:120px}.runtime-row small{display:block;margin-top:4px;font-size:10px}.runtime-row button{font-size:10px;padding:5px 7px;margin:0}.runtime-list>p{font-size:11px;margin:5px 0}.runtime-list>button{margin:4px 0 0;padding:5px 7px;font-size:11px}.workflows{padding:16px;margin:14px 0 0;background:#fff;border:1px solid var(--line);border-radius:12px}.workflow-heading{display:flex;align-items:center;justify-content:space-between;gap:12px;margin-bottom:10px}.workflow-heading h3{font-size:10px;color:var(--muted);font-weight:700;text-transform:uppercase;letter-spacing:1px}.workflow-heading small{text-align:right;font-size:10px}.workflow-row{display:grid;grid-template-columns:minmax(0,1fr) auto;align-items:center;gap:12px;padding:12px;margin-top:8px;background:#fafafa;border:1px solid #e5e5e5;border-radius:8px}.workflow-panel summary{font-size:12px;font-weight:550;padding:4px 0}.workflow-panel summary .status{margin-left:6px}.team-panel{margin-top:14px}.team-panel>summary{display:flex;align-items:center;justify-content:space-between;gap:12px;min-height:52px;width:100%;padding:14px;list-style:none;border:1px solid var(--line);border-radius:8px;background:#fafafa}.team-panel>summary:hover{background:#eee}.team-panel>summary::-webkit-details-marker,.device>summary::-webkit-details-marker{display:none}.team-panel>summary:before{content:"›";font-size:26px;line-height:1;width:24px;text-align:center;color:var(--ink)}.team-panel[open]>summary:before{transform:rotate(90deg)}.team-panel>summary strong{flex:1}.team-body{padding-top:14px}.team-body>select{width:100%}.deploy-controls{display:flex;gap:8px;margin:8px 0 14px}.deploy-controls select{flex:1;min-width:0}.workflow-row strong{font-size:12px;font-weight:550}.workflow-row p{font-size:11px;color:var(--muted);line-height:1.5;margin:5px 0 0;overflow-wrap:anywhere}.workflow-row button{font-size:11px;padding:6px 10px;margin:0}.workflow-release{max-width:180px;font-size:11px}#message{font-size:12px;white-space:pre-wrap;color:#222222;background:#eeeeee;border-radius:8px;padding:12px}#message:empty{display:none}.preview,.gates{background:#f3f3f3;color:#444444;padding:10px 12px;border-radius:8px;font-size:11px;margin:12px 0}.flow>.source{max-width:960px;margin:0 auto 14px}.list-row small{display:block;margin-top:6px}.host-migration{max-width:960px;margin:0 auto 20px}.host-migration>.workflow-heading h2{font-size:18px}.host-migration>.deploy-controls{flex-wrap:wrap}.host-migration>.deploy-controls select{min-width:180px}.pipeline-list{background:#fff;border:1px solid var(--line);border-radius:12px;overflow:hidden;margin-top:6px}.list-row{display:grid;grid-template-columns:minmax(0,1fr) auto;gap:16px;align-items:center;min-height:64px;padding:20px 24px;border-bottom:1px solid var(--line);color:var(--ink)}.list-row:last-child{border:0}.list-row:hover{background:#f5f5f5;text-decoration:none}.list-arrow{font-size:20px;color:var(--muted)}.list-row strong{font-size:14px}#history{border:1px solid var(--line);background:#fff;border-radius:12px;padding:18px 20px;color:var(--muted);font-size:12px}#history .resource{padding:14px 0}#history>summary{font-weight:550;color:var(--ink)}dialog{width:calc(100% - 32px);max-width:660px;max-height:90vh;border:1px solid var(--line);border-radius:16px;padding:0;box-shadow:0 20px 90px #00000040;color:var(--ink)}dialog::backdrop{background:#0000005c}.dialog-content{padding:26px}.dialog-content h3{margin:20px 0 10px}.dialog-content textarea{width:100%;border:1px solid #cfcfcf;border-radius:8px;padding:12px;resize:vertical;font:12px ui-monospace,monospace}.dialog-footer{margin-top:20px;padding-top:12px;border-top:1px solid var(--line)}label{display:block;margin:12px 0;font-size:12px}input[type=checkbox]{margin-right:8px;min-height:0}.dialog-error{font-size:12px;color:#222222}
@media(max-width:1150px){main{padding:24px}.source,.workflows{padding:14px}.resources{padding:0 14px}.stage-heading{padding:14px}}
@media(max-width:900px){.stages{grid-template-columns:1fr}.source,.stage-column,.stage-column.production,.connector{grid-column:1;grid-row:auto}.connector{padding:2px;height:40px;position:relative}.connector:before{content:"";position:absolute;width:1px;background:#cccccc;top:0;bottom:0;left:50%}.arrow{transform:rotate(90deg);position:relative;width:28px;height:28px;min-height:28px;font-size:16px;margin-top:4px}.connector small{display:none}.source .primary{width:auto}.source select{max-width:520px;display:block}.workflows{margin:12px 0}.team-body{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:0 20px}.team-body>select,.team-body>.deploy-controls,.team-body>button{grid-column:1/-1}.team-body>button{justify-self:start}}
@media(max-width:560px){main{padding:20px 16px}header{align-items:flex-start;gap:12px;margin-bottom:20px}h1{font-size:24px}header p{font-size:11px}.refresh-tools{gap:4px;max-width:125px}.sync-state{font-size:10px;text-align:right}.team-body{display:block}.list-row{padding:18px 16px;gap:12px}.dialog-content{padding:20px}.workflow-row{padding:10px}.source,.stage-heading{padding:16px}}

`;
function browser(cleanupCompleted: typeof pipelineCleanupCompleted) {
  const routes = (window as unknown as {pipelineRoutes:Record<string,string>}).pipelineRoutes;
  const message=document.querySelector('#message')!;
  const sourceRoot=document.querySelector('#source')!;
  const append=(parent:Node,...children:Node[])=>{for(const child of children)parent.appendChild(child);};
  const element=<K extends keyof HTMLElementTagNameMap>(tag:K,text?:string,cls?:string)=>{const el=document.createElement(tag);if(text)el.textContent=text;if(cls)el.className=cls;return el;};
  const button=(label:string,fn:()=>Promise<void>)=>{const el=element('button',label) as HTMLButtonElement;el.onclick=async()=>{el.disabled=true;try{message.textContent='';await fn();}catch(e){message.textContent=e instanceof Error?e.message:'Request failed';const dialogError=document.querySelector('.dialog-error');if(dialogError)dialogError.textContent=message.textContent;}finally{el.disabled=false;}};return el;};
  function askOperator(question:string,reasonRequired=false,entryLabel?:string):Promise<string|null>{
    return new Promise(resolve=>{
      const dialog=element('dialog');const content=element('div',undefined,'dialog-content');
      const title=element('h2',entryLabel??(reasonRequired?'Record exception reason':'Confirm pipeline action'));
      append(content,title,element('p',question));
      const reason=reasonRequired?element('textarea'):null;
      if(reason){reason.setAttribute('aria-label',entryLabel??'Reason');reason.rows=3;append(content,reason);}
      const footer=element('div',undefined,'dialog-footer');
      const cancel=element('button','Cancel'),submit=element('button',entryLabel?'Continue':reasonRequired?'Record exception':'Confirm','primary');
      submit.disabled=reasonRequired;
      reason?.addEventListener('input',()=>{submit.disabled=!reason.value.trim();});
      let result:string|null=null;
      cancel.onclick=()=>dialog.close();
      submit.onclick=()=>{if(reasonRequired&&!reason?.value.trim())return;result=reason?reason.value.trim():'confirmed';dialog.close();};
      dialog.addEventListener('close',()=>{dialog.remove();resolve(result);},{once:true});
      append(footer,cancel,submit);append(content,footer);append(dialog,content);append(document.body,dialog);
      dialog.showModal();(reason||cancel).focus();
    });
  }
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
  type Source=components['schemas']['PipelineSource'];
  let sourceCache:Source|null=null;let sourceCheckedAt=0;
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
  const quarantinedTestFlightUpload=(job:Job,sha:string,jobs:Job[])=>{
    const check=jobs.find(j=>j.action==='reconcile'&&j.targetJobId===job.id);
    const proof=check?.reconciliation,resource=proof?.resource;
    return job.action==='resource-release'&&job.resourceId==='testflight'&&
      job.state==='uncertain'&&job.sha!==sha&&!job.resourceReceipt&&
      check?.state==='succeeded'&&proof?.targetJobId===job.id&&
      proof.expectedUpdatedAt===job.updatedAt&&proof.outcome==='unknown'&&
      proof.runnerState==='idle'&&fresh(proof.checkedAt)&&
      resource?.resourceId==='testflight'&&resource.sha===job.sha&&(
        resource.storeState==='present'&&['present','unknown'].includes(resource.preparationState)||
        resource.storeState==='absent'&&resource.preparationState==='present');
  };
  const quarantinedWebPublication=(job:Job,sha:string,jobs:Job[])=>{
    const check=jobs.find(j=>j.action==='reconcile'&&j.targetJobId===job.id);
    const proof=check?.reconciliation,resource=proof?.resource;
    return job.action==='resource-release'&&job.resourceId==='public-worker'&&
      job.state==='uncertain'&&job.sha!==sha&&!job.resourceReceipt&&
      check?.state==='succeeded'&&proof?.targetJobId===job.id&&
      proof.expectedUpdatedAt===job.updatedAt&&proof.outcome==='unknown'&&
      proof.runnerState==='idle'&&fresh(proof.checkedAt)&&
      resource?.resourceId==='public-worker'&&resource.sha===job.sha&&
      resource.publicationState==='unknown'&&['present','unknown'].includes(resource.preparationState);
  };
  async function refreshOnce(forceCommits:boolean){
    syncState.textContent='Updating…';syncState.dataset.state='loading';
    let data:Snapshot;let source:Source|null;
    try{[data,source]=await Promise.all([api('snapshot') as Promise<Snapshot>,commits(forceCommits)]);}
    catch(error){syncState.textContent='Update failed · Retry refresh';syncState.dataset.state='error';throw error;}
    const hostBuildProducer=(deviceId:string,sha:string)=>{
      const device=data.teams.flatMap(team=>team.devices).find(d=>d.deviceId===deviceId);
      const summary=source?.hostProducers?.find(s=>s.platform===device?.platform);
      if(!device||!summary||!fresh(summary.observedAt))return null;
      const matches=summary.producers.filter(p=>p.sourceCommit===sha&&p.platform===device.platform&&p.deviceIds.includes(deviceId));
      if(matches.length!==1||matches[0].buildFlavor!=='managed-existing-vm')return null;
      const producer=matches[0];
      if(producer.admission&&(source?.headSha!==sha||!fresh(source.checkedAt)))return null;
      return producer;
    };
    const hostBuildInputs=(deviceId:string,sha:string)=>{
      const producer=hostBuildProducer(deviceId,sha);
      if(!producer)throw Error('Refresh and select one admitted host producer for this revision and original device.');
      return producer.admission?{hostProducerRecipeId:producer.admission.recipeId}:{};
    };
    if(refreshError&&message.textContent===refreshError)message.textContent='';refreshError=null;
    syncState.textContent='Updated '+new Date().toLocaleTimeString([],{hour:'2-digit',minute:'2-digit'});syncState.dataset.state='ready';
    const freshness=[...data.inventory.map(i=>[fresh(i.observedAt),'computerMetrics' in i&&fresh(i.computerMetrics?.sampledAt),'health' in i&&fresh(i.health?.checkedAt),'health' in i&&fresh(i.health?.publicAliasCheckedAt)]),...(data.observations||[]).map(o=>[fresh(o.checkedAt),fresh(o.computerMetrics?.sampledAt),fresh(o.health?.checkedAt),fresh(o.health?.publicAliasCheckedAt)]),(data.policies||[]).flatMap(p=>p.steps.filter(s=>s.type==='not-before').map(s=>Date.now()>=s.notBefore))];
    const renderKey=JSON.stringify([location.hash,data,source,freshness]);
    if(renderKey===lastRenderKey)return;
    const activeLabel=document.activeElement?.getAttribute('aria-label');
    const expanded=new Set(Array.from(document.querySelectorAll<HTMLDetailsElement>('details[data-panel][open]')).map(d=>d.dataset.panel));
    const selectedSha=(sourceRoot.querySelector('select') as HTMLSelectElement|null)?.value;
    const selections=new Map((Array.from(document.querySelectorAll('#flows select[aria-label], #source select[aria-label]')) as unknown as HTMLSelectElement[]).map(s=>[s.getAttribute('aria-label')!,s.value]));
    const restoreSelection=(s:HTMLSelectElement)=>{const value=selections.get(s.getAttribute('aria-label')!);if(value!==undefined&&Array.from(s.options).some(o=>o.value===value))s.value=value;};
    const root=document.querySelector('#flows')!;root.replaceChildren();sourceRoot.replaceChildren();
    const finishRender=()=>{
      lastRenderKey=renderKey;
      if(activeLabel){const target=Array.from(document.querySelectorAll<HTMLElement>('[aria-label]')).find(e=>e.getAttribute('aria-label')===activeLabel);target?.focus({preventScroll:true});}
    };
    append(sourceRoot,element('small','SOURCE'),element('h3','GitHub · source'));
    const select=element('select') as HTMLSelectElement;select.setAttribute('aria-label','GitHub source revision');
    for(const commit of source?.commits||[]){const option=element('option',commit.sha.slice(0,12)+' · '+commit.message) as HTMLOptionElement;option.value=commit.sha;append(select,option);}
    if(selectedSha&&Array.from(select.options).some(o=>o.value===selectedSha))select.value=selectedSha;
    append(sourceRoot,element('p',source?.headSha?'Latest on master · '+source.headSha.slice(0,12):'GitHub is not connected. No revision or deployment status is assumed.'),select);
    const observedJobs=[...new Map([...(data.desktopRolloutJobs??[]),...data.jobs].map(job=>[job.id,job])).values()].sort((a,b)=>b.createdAt-a.createdAt);
    const hostJobs=[...new Map([...(data.hostRolloutJobs??[]),...observedJobs].map(job=>[job.id,job])).values()].filter(job=>job.deploymentTarget==='host-controller').sort((a,b)=>b.createdAt-a.createdAt);
    const devicesInChannel=(channel:string)=>data.teams.filter(team=>team.channel===channel).flatMap(team=>team.devices);
    const migrationDevices=data.teams.flatMap(team=>team.devices);
    const hostMigrationFor=(device:typeof migrationDevices[number])=>{
      const deployments=hostJobs.filter(j=>['canary','promote'].includes(j.action)&&j.deviceIds.includes(device.deviceId));
      const latest=deployments[0],latestNonCancelled=deployments.find(job=>job.state!=='cancelled'),installed=deployments.filter(j=>j.state==='succeeded'&&j.hostControllerReceipts?.[device.deviceId]).sort((a,b)=>b.hostControllerReceipts![device.deviceId].checkedAt-a.hostControllerReceipts![device.deviceId].checkedAt)[0];
      const receipt=installed?.hostControllerReceipts?.[device.deviceId],check=installed?.hostAcceptance?.[device.deviceId];
      const bound=!!receipt&&receipt.deviceId===device.deviceId&&receipt.physicalHost===device.host&&check?.deploymentId===installed?.id&&check?.deviceId===device.deviceId&&check?.physicalHost===device.host&&check?.hostSource===receipt.sourceCommit&&check.installerSha256===receipt.installerSha256;
      const changed=!!latestNonCancelled&&!!installed&&latestNonCancelled.id!==installed.id&&latestNonCancelled.createdAt>=installed.createdAt;
      const gates=check?Object.entries(check.gates):[];
      const verified=bound&&!changed&&gates.length>0&&gates.every(([,gate])=>gate.state==='verified')&&!check?.ownershipHeld;
      return {latest,latestNonCancelled,installed,receipt,check,changed,gates,verified};
    };
    const selected=location.hash.slice(1),flows=data.flows||[];
    const packages=flows.flatMap(flow=>(flow.packages??[{packageName:flow.name,deploymentTarget:undefined}]).map(pkg=>({...flow,package:pkg,name:pkg.packageName.slice(pkg.packageName.lastIndexOf('/')+1)})));
    const selectedFlow=packages.find(flow=>flow.name===selected)||packages.find(flow=>flow.id===selected);
    const hostPage=selectedFlow?.package.deploymentTarget==='host-controller';
    const deploymentTarget=selectedFlow?.package.deploymentTarget??'guest-desktop';
    const desktopJobs=(hostPage?hostJobs:observedJobs).filter(j=>!j.flowId&&(j.deploymentTarget??'guest-desktop')===deploymentTarget&&!['resource-release','reconcile','cancel'].includes(j.action)&&!j.workflowForDeploy);
    const releases=desktopJobs.filter(j=>j.action==='build'&&j.state==='succeeded');
    const deploymentFor=(channel:string)=>desktopJobs.find(j=>j.action===(channel==='canary'?'canary':'promote'));
    const workflowSteps=(deployment:Job|undefined)=>{const latest=new Map<string,Job>();for(const job of deployment?observedJobs.filter(j=>j.workflowForDeploy===deployment.id):[]){const key=job.action+':'+job.deviceIds.join(',');if(!latest.has(key))latest.set(key,job);}return [...latest.values()];};
    const releaseLabel=(release:Job)=>(release.deploymentTarget==='host-controller'?'Host app · ':'VM app · ')+(release.sha?.slice(0,12)||release.id)+(release.buildMode==='managed-runtime'?' · VM runtime':release.buildMode==='managed-shell'?' · VM shell':' · Native installer')+' · '+Object.keys(release.build?.modes||{}).map(p=>p==='mac'?'macOS':p==='win'?'Windows':p).join(' + ');
    const canaryVerified=(releaseId:string)=>{const release=releases.find(r=>r.id===releaseId);const platforms=Object.keys(release?.build?.modes||{});const devices=devicesInChannel('canary').filter(d=>platforms.includes(d.platform));return !!release&&devices.length>0&&devices.every(d=>{
      const job=desktopJobs.find(j=>j.action==='canary'&&j.deviceIds.includes(d.deviceId)&&(j.deploymentTarget??'guest-desktop')===(release.deploymentTarget??'guest-desktop')),result=job?.results?.[d.deviceId];
      if(release.deploymentTarget==='host-controller'){
        const receipt=job?.hostControllerReceipts?.[d.deviceId],installer=release.build?.hostControllerInstallers?.[d.platform as 'mac'|'win'];
        return job?.releaseId===releaseId&&job.state==='succeeded'&&!!receipt&&!!installer&&receipt.sourceCommit===installer.sourceCommit&&receipt.installerSha256===installer.installerSha256&&receipt.installedVersion===installer.installedVersion&&receipt.physicalHost===d.host&&!observedJobs.some(r=>r.action==='permission-reset'&&r.createdAt>=job.createdAt&&r.deviceIds.includes(d.deviceId)&&r.state!=='cancelled')&&observedJobs.some(j=>j.action==='sanity'&&j.channel==='canary'&&j.state==='succeeded'&&j.createdAt>=job.updatedAt&&j.results?.[d.deviceId]?.health?.state==='healthy');
      }
      return job?.releaseId===releaseId&&job.state==='succeeded'&&!!result&&result.generations.some(g=>g.id===result.activeGenerationId&&g.live&&g.gitCommit===release.sha)&&!observedJobs.some(r=>r.action==='permission-reset'&&r.createdAt>=job.createdAt&&r.deviceIds.includes(d.deviceId)&&r.state!=='cancelled')&&observedJobs.some(j=>j.action==='sanity'&&j.channel==='canary'&&j.state==='succeeded'&&j.createdAt>=job.updatedAt&&j.results?.[d.deviceId]?.activeGenerationId===result.activeGenerationId&&j.results[d.deviceId].generations.some(g=>g.id===result.activeGenerationId&&g.live&&g.gitCommit===release.sha));
    });};
    (document.querySelector('#history') as HTMLElement).hidden=!selectedFlow;
    document.querySelector('#pipeline-title')!.textContent=selectedFlow?.name||'Pipelines';
    const cdBadge=document.querySelector<HTMLElement>('#cd-badge')!;
    cdBadge.hidden=data.cd?.full!==true;
    cdBadge.title=data.cd?.full?'All connected deployment paths automatically release changed packages with verified receipts':'';
    const cdProgress=document.querySelector<HTMLElement>('#cd-progress')!;
    cdProgress.textContent=data.cd?.full?'':data.cd?.reasons?.[0]||'CD status unavailable';
    const cdDetails=document.querySelector<HTMLElement>('#cd-details')!;
    cdDetails.hidden=data.cd?.full===true;
    const cdReasons=document.querySelector<HTMLElement>('#cd-reasons')!;
    cdReasons.replaceChildren(...(data.cd?.reasons||['CD status unavailable']).map(reason=>element('li',reason)));
    if(!selectedFlow){
      sourceRoot.setAttribute('hidden','');
      (document.querySelector('#history') as HTMLElement).hidden=true;
      const list=element('nav',undefined,'pipeline-list');list.setAttribute('aria-label','Pipelines');
      for(const flow of packages){const link=element('a',undefined,'list-row');link.href='#'+flow.name;const arrow=element('span','→','list-arrow');arrow.setAttribute('aria-hidden','true');append(link,element('strong',flow.name),arrow);append(list,link);}
      append(root,list);
      finishRender();return;
    }
    sourceRoot.removeAttribute('hidden');const back=element('a','← All pipelines','back') as HTMLAnchorElement;back.href='#';append(root,back);
    for(const flow of selectedFlow?[selectedFlow]:[]){
      const row=element('section',undefined,'flow');const heading=element('div',undefined,'flow-title');append(heading,element('h2',flow.name),element('span',flow.id==='desktop'?'Device canary → managed teams + customer installers':'Independent release flow'));append(row,heading);
      let migrationPanel:HTMLElement|undefined;
      if(hostPage){
        const devices=migrationDevices;
        const panel=element('section',undefined,'workflows host-migration');panel.setAttribute('aria-label',flow.name+' deployment and migration');
        const panelHeading=element('div',undefined,'workflow-heading');const progress=element('span',undefined,'status');
        append(panelHeading,element('h2',flow.name+' migration'),progress);append(panel,panelHeading);
        append(panel,element('p','Original physical hosts and VMs. Installation and verified VM control are tracked separately; enrollment and merged source do not mark a device migrated.','muted'));
        const cdPanel=element('section',undefined,'resource');cdPanel.setAttribute('aria-label','Host continuous deployment');
        append(cdPanel,element('h3','Host continuous deployment'),element('p','Build the latest changed source, stage on the original canary devices, then verify host and guest acceptance. Production delivery is a separate scope using the same signed installer. Native approvals remain required.','muted'));
        if(!data.hostCd)append(cdPanel,element('p','Host CD is unavailable in the loaded Pipeline.','device-issue'));
        else for(const platform of ['mac','win'] as const){
          const cd=data.hostCd,policy=cd.policies.find(p=>p.platform===platform)!,rollout=cd.rollouts.find(r=>r.platform===platform),label=platform==='mac'?'macOS':'Windows';
          const section=element('div',undefined,'resource'),heading=element('div',undefined,'resource-top');
          const current=rollout?.source===cd.desiredSource&&rollout?.state==='verified'&&rollout.channel===policy.channel&&rollout.recipeId===policy.recipeId;
          append(heading,element('h3',label),element('span',!policy.enabled?'Disabled':current?'Verified '+policy.channel:rollout?.state==='verified'?'Waiting for '+policy.channel+' admission':rollout?.state.replace(/-/g,' ')||'Waiting for admission','status '+(policy.enabled&&current?'good':'')));append(section,heading);
          const recipes=element('select');recipes.setAttribute('aria-label',label+' host CD recipe');const ids=new Set<string>();
          if(policy.recipeId)ids.add(policy.recipeId);
          for(const summary of source?.hostProducers??[])if(summary.platform===platform&&fresh(summary.observedAt))for(const producer of summary.producers)if(producer.sourceCommit===source?.headSha&&producer.admission)ids.add(producer.admission.recipeId);
          for(const id of ids){const option=element('option',id);option.value=id;append(recipes,option);}if(policy.recipeId)recipes.value=policy.recipeId;
          if(!ids.size){const option=element('option','No native recipe reported');option.value='';append(recipes,option);}
          const canary=devicesInChannel('canary').filter(d=>d.platform===platform),production=devicesInChannel('production').filter(d=>d.platform===platform);
          append(section,element('p','Original canary: '+(canary.map(d=>d.name).join(', ')||'Not configured')+' · Production: '+(production.map(d=>d.name).join(', ')||'Not configured'),'muted'));
          const scope=element('select');scope.setAttribute('aria-label',label+' host CD scope');
          for(const [value,text]of [['canary','Original canary devices'],['production','Canary then production']]){const option=element('option',text);option.value=value;append(scope,option);}scope.value=policy.channel;
          scope.disabled=policy.enabled||!!rollout&&!['verified','failed'].includes(rollout.state);recipes.disabled=scope.disabled;
          const toggle=button((policy.enabled?'Pause ':'Enable ')+label+' host CD',async()=>control({action:'configure-host-cd',platform,channel:scope.value as 'canary'|'production',expectedRevision:policy.revision,enabled:!policy.enabled,recipeId:recipes.value}));
          const update=()=>{toggle.disabled=!recipes.value||!policy.enabled&&(!canary.length||scope.value==='production'&&(!production.length||!data.policies?.find(p=>p.flowId==='desktop'&&p.channel==='production')?.deployEnabled));};recipes.addEventListener('change',update);scope.addEventListener('change',update);update();append(section,scope,recipes,toggle);
          if(policy.enabled&&rollout?.state==='failed'&&rollout.source===cd.desiredSource&&rollout.channel===policy.channel&&rollout.recipeId===policy.recipeId)
            append(section,button('Retry '+label+' host build',async()=>control({action:'configure-host-cd',platform,channel:policy.channel,expectedRevision:policy.revision,enabled:true,recipeId:policy.recipeId})));
          if(cd.desiredSource)append(section,element('p','Desired source · '+cd.desiredSource,'mono'));
          if(rollout){append(section,element('p','Admitted rollout · '+rollout.channel+' · '+rollout.recipeId+' · '+rollout.source+' · '+rollout.state.replace(/-/g,' '),'mono'));if(rollout.reason)append(section,element('p',rollout.reason,'device-issue'));
            for(const originalId of [...rollout.canaryJobIds,...rollout.productionJobIds]){
              const original=[...observedJobs,...hostJobs].find(j=>j.id===originalId);if(!original||!['failed','cancelled'].includes(original.state))continue;
              const replacements=hostJobs.filter(j=>j.action===original.action&&j.state==='succeeded'&&j.deploymentTarget==='host-controller'&&j.releaseId===rollout.buildJobId&&j.sha===rollout.source&&j.deviceIds.length===1&&j.deviceIds[0]===original.deviceIds[0]&&j.createdAt>=original.updatedAt&&!j.hostCdRolloutId);
              if(!replacements.length){append(section,element('p','Recovery keeps failed deployment '+originalId+'. A later successful deployment of this same installer on the same original device needs full host, guest and post-install acceptance before it can replace the CD binding.','muted'));continue;}
              const replacement=element('select');replacement.setAttribute('aria-label',label+' verified recovery deployment for '+originalId);for(const j of replacements){const option=element('option',j.id);option.value=j.id;append(replacement,option);}
              append(section,replacement,button('Adopt verified recovery',async()=>control({action:'adopt-host-cd-deployment',platform,rolloutId:rollout.id,originalJobId:originalId,replacementJobId:replacement.value})));
            }
          }
          const blocker=cd.blockers.find(b=>b.platform===platform);if(policy.enabled&&blocker)append(section,element('p',blocker.reason,'device-issue'));append(cdPanel,section);
        }
        append(panel,cdPanel);
        const producerStatus=element('p',undefined,'muted');append(panel,producerStatus);
        const summaries=source?.hostProducers??[];
        producerStatus.textContent=['mac','win'].filter(platform=>devices.some(d=>d.platform===platform)).map(platform=>{
          const observed=summaries.find(s=>s.platform===platform),label=platform==='mac'?'macOS':'Windows';
          return !observed?label+' · Producer configuration not reported':!fresh(observed.observedAt)?label+' · Producer observation stale':label+' · '+(observed.count===0?'Unconfigured · 0 producers':observed.count+' configured producer'+(observed.count===1?'':'s'))+' · '+new Date(observed.observedAt).toLocaleString();
        }).join(' | ')+'. Configuration does not prove native signing or artifact qualification.';
        const rows=element('div');append(panel,rows);migrationPanel=panel;
        const renderMigration=()=>{
          rows.replaceChildren();let migrated=0;
          for(const device of devices){
            const {latest,latestNonCancelled,installed,receipt,check,changed,gates,verified}=hostMigrationFor(device);
            if(verified)migrated++;
            const card=element('article',undefined,'resource');const heading=element('div',undefined,'resource-top');
            append(heading,element('h3',device.name),element('span',verified?'Verified migration':latestNonCancelled?.state==='uncertain'?'Outcome uncertain':receipt?'Control acceptance pending':'Not migrated','status '+(verified?'good':latestNonCancelled?.state==='uncertain'?'warning':'')));append(card,heading,element('small',(device.platform==='mac'?'macOS':'Windows')+' · Original host '+device.host));
            append(card,element('p',receipt?'Last verified install · '+receipt.installedVersion+' · '+receipt.sourceCommit+' · '+new Date(receipt.checkedAt).toLocaleString():'Last verified install · Not recorded. A legacy app or enrollment is not a host deployment receipt.','mono'));
            if(receipt)append(card,element('small','Historical installer receipt · '+receipt.nativeSignatureAdmitted+'. This does not establish the host app currently running.'));
            append(card,element('p',latest?'Current rollout · '+latest.state+' · '+latest.id+(latest.sha?' · '+latest.sha.slice(0,12):''):'Current rollout · No host-app deployment recorded.','mono'));
            if(latest?.blockingReason||latest?.error)append(card,element('p',latest.blockingReason||latest.error,'device-issue'));
            if(latestNonCancelled&&latestNonCancelled.id!==latest?.id)append(card,element('p','Last non-cancelled rollout · '+latestNonCancelled.state+' · '+latestNonCancelled.id+(latestNonCancelled.blockingReason||latestNonCancelled.error?' · '+(latestNonCancelled.blockingReason||latestNonCancelled.error):''),'device-issue'));
            const deviceBuild=hostJobs.find(j=>j.action==='build'&&j.deploymentTarget==='host-controller'&&j.deviceIds.includes(device.deviceId));
            append(card,element('small',deviceBuild?'Latest host build · '+deviceBuild.state+' · '+deviceBuild.id+(deviceBuild.blockingReason||deviceBuild.error?' · '+(deviceBuild.blockingReason||deviceBuild.error):''):'Latest host build · Not recorded.'));
            if(changed)append(card,element('p','A newer host rollout has not produced a verified replacement receipt and control outcome. Reinspect the original job; the historical receipt is not current acceptance.','device-issue'));
            if(!check)append(card,element('p','VM control · Not inspected for a successful original host installation.','muted'));
            else{
              const detail=element('details');append(detail,element('summary','VM control · '+(verified?'Verified at '+new Date(check.updatedAt).toLocaleString():changed?'Requires recheck':gates.some(([,g])=>g.state==='failed'||g.state==='blocked')?'Blocked':'Pending')));
              for(const [name,gate]of gates)append(detail,element('p',name.replace(/-/g,' ')+' · '+gate.state+' · '+gate.reason.replace(/-/g,' '),'mono'));
              if(check.ownershipHeld)append(detail,element('p','Original native action or terminal remains unresolved. Inspect its audit ID without replaying it.','device-issue'));append(card,detail);
            }
            const inspect=button('Inspect VM control',async()=>{if(!installed)return;await control({action:'verify-host-features',deploymentId:installed.id,deviceId:device.deviceId,expectedRevision:check?.revision??0});});inspect.disabled=!receipt||changed||check?.workerActive===true;append(card,inspect);append(rows,card);
          }
          progress.textContent=migrated+' of '+devices.length+' migrations verified';
        };
        renderMigration();
      }
      const stages=element('div',undefined,'stages');append(stages,sourceRoot);append(row,stages);append(root,row);
      for(const channel of ['canary','production'] as const){
        const policy=data.policies?.find(p=>p.flowId===flow.id&&p.channel===channel)||{flowId:flow.id,channel,revision:0,deployEnabled:false,rollbackEnabled:false,autoRollbackEnabled:false,autoDeployEnabled:false,steps:[],approvals:[]};
        const arrow=button('→',async()=>editTransition(policy,flow.id==='desktop'?releases:observedJobs.filter(j=>j.action==='resource-release'&&j.flowId===flow.id&&(j.channel===channel||flow.id==='mobile'&&j.pairedMobileRelease)&&j.state==='queued'),devicesInChannel(channel),data,deploymentTarget));arrow.className='arrow '+(policy.deployEnabled?'enabled':'');arrow.setAttribute('aria-label',(channel==='canary'?'Source to Staging':'Staging to Production')+' transition — '+(policy.deployEnabled?'enabled':'disabled'));arrow.title='Enable / disable deploys and rollbacks';const connector=element('div',undefined,'connector');append(connector,arrow,element('small',policy.deployEnabled?'Enabled':'Disabled'));append(stages,connector);
        const stage=element('div',undefined,'stage '+(channel==='production'?'production':''));const stageHeading=element('div',undefined,'stage-heading');append(stageHeading,element('h3',channel==='canary'?'Staging':'Production'),element('small',policy.deployEnabled?'Deploys enabled':'Deploys disabled'));const deployment=flow.id==='desktop'?deploymentFor(channel):observedJobs.find(j=>j.action==='resource-release'&&!j.compileOnly&&j.flowId===flow.id&&j.channel===channel);
        const failedWorkflow=deployment&&deployment.state!=='cancelled'&&workflowSteps(deployment).some(j=>!deployment.workflowBypasses?.some(b=>b.workflowId===j.id)&&workflowFailed(j));
        if(failedWorkflow)append(stageHeading,element('span','Workflow failed','status failed'));
        append(stage,stageHeading);const cards=element('div',undefined,'resources');append(stage,cards);const stageColumn=element('div',undefined,'stage-column '+(channel==='production'?'production':''));append(stageColumn,stage);append(stages,stageColumn);
        for(const resource of flow.resources.filter(r=>r.stage===channel&&(!hostPage||r.id!=='desktop-download'))){
          const card=element('article',undefined,'resource');append(cards,card);const top=element('div',undefined,'resource-top');append(top,element('h3',resource.name),element('span',resource.integration==='pending'?'Not connected':resource.integration==='local'?'Local':'No executions','status'));append(card,top,element('small',resource.provider));
          if(resource.url){const link=element('a',resource.url.replace('https://','')) as HTMLAnchorElement;link.href=resource.url;link.target='_blank';link.rel='noopener';const paragraph=element('p');append(paragraph,link);append(card,paragraph);}
          if(resource.integration==='shared-release'){
            const primary=resource.id==='app-store'?'testflight':'google-play';
            const shared=observedJobs.find(j=>j.action==='resource-release'&&j.resourceId===primary&&(j.pairedMobileRelease||resource.id==='app-store'&&j.submitForReview));
            top.querySelector('.status')!.textContent=shared?.state==='succeeded'?(resource.id==='app-store'?'Submitted for review':'Track assigned'):shared?shared.state:'Shared artifact';
            append(card,element('p',shared?.resourceReceipt?.evidence||shared?.blockingReason||shared?.error||resource.note));
          }
          if(resource.id==='model-proxy'){
            const service=source?.modelProxy;
            const fresh=service&&Date.now()-service.checkedAt<=180000;
            const status=!fresh?'Service observation unavailable or stale':service.state==='healthy'?'Public model ingress and its original Mike service are healthy':service.reason.replace(/-/g,' ');
            append(card,element('p',status),element('small',fresh?'Mike · '+(service.releaseId??'release unknown')+' · '+(service.sourceCommit?.slice(0,12)??'legacy source unrecorded')+' · observed '+new Date(service.checkedAt).toLocaleString():'Refresh after the managed runner reports the existing service.'));
          }
          if(resource.integration==='resource-runner'){
            const latest=observedJobs.find(j=>j.action==='resource-release'&&!j.compileOnly&&!j.listenerUpdateOnly&&j.resourceId===resource.id);
            const badge=top.querySelector('.status')!;badge.textContent=latest?latest.state:'Ready';badge.className='status '+(latest?.state==='succeeded'?'good':latest?.state==='failed'||latest?.state==='uncertain'?'failed':'');
            if(latest)append(card,element('p',(latest.sha||'').slice(0,12)+' · '+new Date(latest.updatedAt).toLocaleString(),'mono'),element('p',latest.resourceReceipt?.evidence||latest.blockingReason||latest.error||'Queued for the managed Mac runner','muted'));
            const mobile=resource.id==='testflight'||resource.id==='google-play';
            const release=button(mobile?(resource.id==='testflight'?'Build → TestFlight → App Store review':'Release to internal + production'):'Build and deploy',async()=>command({action:'resource-release',flowId:flow.id as 'public-api'|'mobile'|'web'|'model-proxy',resourceId:resource.id as 'public-worker'|'testflight'|'google-play'|'website'|'web-app'|'model-proxy',channel,sha:select.value,...(resource.id==='testflight'?{submitForReview:true}:resource.id==='google-play'?{pairedMobileRelease:true}:{})}));
            const partialListener=observedJobs.find(j=>j.listenerUpdateOnly&&j.state==='uncertain'&&j.listenerUpdate?.version===2&&j.listenerUpdate.state==='build-ready'&&j.listenerUpdate.revision===3&&!j.listenerContinuation&&!j.listenerContinuedBy&&!observedJobs.some(c=>c.listenerContinuation?.parentJobId===j.id));
            const listenerUpdate=resource.id==='public-worker'?button(partialListener?'Continue listener update':'Update build and command listeners',async()=>command({action:'resource-release',flowId:'public-api',resourceId:'public-worker',channel:'production',sha:select.value,listenerUpdateOnly:true,...(partialListener?{continueListenerJobId:partialListener.id,expectedListenerUpdatedAt:partialListener.updatedAt}:{})})):null;
            if(listenerUpdate){const last=observedJobs.find(j=>j.listenerUpdateOnly);append(card,listenerUpdate,element('small',last?'Build and command listeners '+last.state+' / '+(last.listenerUpdate?.state??'waiting')+' · '+(last.sha??'').slice(0,12)+(last.listenerUpdate?.newPid?' · PID '+last.listenerUpdate.newPid:'')+(last.error?' · '+last.error:''):'Creates an exact-source listener update. The original-profile one-shot updater must be admitted after active work settles; no Worker publication.'));
            }
            const cacheCheck=resource.id==='testflight'?button('Check native cache',async()=>command({action:'resource-release',flowId:'mobile',resourceId:'testflight',channel:'canary',sha:select.value,compileOnly:true})):null;
            if(cacheCheck){const measurement=observedJobs.find(j=>j.action==='resource-release'&&j.resourceId==='testflight'&&j.compileOnly);append(card,cacheCheck,element('small',measurement?'Cache check '+measurement.state+': '+(measurement.resourceReceipt?.evidence||measurement.error||measurement.blockingReason||'Waiting for native compilation'):'Compiles the selected source with persistent caches. No signing, upload or store submission.'));}
            if(resource.id==='testflight'&&latest?.state==='failed'&&latest.reconciliation?.resource?.preparationState==='unsigned'){
              const resume=button('Resume signing and upload',async()=>command({action:'resource-release',flowId:'mobile',resourceId:'testflight',channel:'canary',sha:select.value,submitForReview:true,resumeFromJobId:latest.id,expectedUpdatedAt:latest.updatedAt}));
              resume.disabled=!source?.commits.find(c=>c.sha===select.value)?.iosReviewSubmission||!policy.deployEnabled||!source?.commits.length;append(card,resume,element('small','Uses the verified retained native archive; no native recompilation.'));
            }
            const update=()=>{if(cacheCheck)cacheCheck.disabled=!policy.deployEnabled||!source?.commits.find(c=>c.sha===select.value)?.iosCompileOnly||observedJobs.some(j=>j.action==='resource-release'&&j.resourceId===resource.id&&['queued','running','dispatching','uncertain'].includes(j.state));release.disabled=latest?.reconciliation?.resource?.preparationState==='unsigned'||!source?.commits.length||!policy.deployEnabled||resource.id==='testflight'&&!source?.commits.find(c=>c.sha===select.value)?.iosReviewSubmission||resource.id==='google-play'&&!source?.commits.find(c=>c.sha===select.value)?.pairedMobileRelease||resource.id==='google-play'&&!data.policies?.find(p=>p.flowId==='mobile'&&p.channel===(channel==='canary'?'production':'canary'))?.deployEnabled||observedJobs.some(j=>j.action==='resource-release'&&!j.listenerUpdateOnly&&j.resourceId===resource.id&&['queued','running','dispatching','uncertain'].includes(j.state)&&!(resource.id==='testflight'&&quarantinedTestFlightUpload(j,select.value,observedJobs))&&!(resource.id==='public-worker'&&quarantinedWebPublication(j,select.value,observedJobs)));;if(listenerUpdate)listenerUpdate.disabled=!source?.commits.length||!policy.deployEnabled||observedJobs.some(j=>j.listenerUpdateOnly&&j.listenerUpdate?.state!=='verified'&&!j.listenerContinuedBy&&j.id!==partialListener?.id&&['queued','running','dispatching','uncertain'].includes(j.state))||Boolean(partialListener&&select.value===partialListener.sha);};select.addEventListener('change',update);update();append(card,release,element('small',resource.note));
          }
          if(resource.integration==='desktop-runner'){
            const team={name:data.teams.filter(t=>t.channel===channel).map(t=>t.name).join(' + '),devices:devicesInChannel(channel)};
            top.querySelector('.status')!.textContent=team.devices.length+(team.devices.length===1?' device':' devices');
            const stageJob=deploymentFor(channel);
            if(stageJob){const badge=top.querySelector('.status')!;badge.textContent='Last deploy · '+stageJob.state;badge.className='status '+(stageJob.state==='succeeded'?'good':stageJob.state==='failed'?'failed':'running');append(card,element('p',(stageJob.sha||'').slice(0,12)+' · '+new Date(stageJob.updatedAt).toLocaleString(),'mono'));}
            if(channel==='canary'){
              const buildTarget=document.createElement('select');buildTarget.setAttribute('aria-label','Build target');
              const placeholder=element('option','Select a build target') as HTMLOptionElement;placeholder.value='';append(buildTarget,placeholder);
              for(const device of team.devices){const option=element('option',device.name+' · '+(device.platform==='mac'?'macOS':'Windows')) as HTMLOptionElement;option.value=device.deviceId;append(buildTarget,option);}
              restoreSelection(buildTarget);
              const buildComponent=document.createElement('select');buildComponent.setAttribute('aria-label','Desktop deployment component');
              const component=hostPage?'Host app · shared customer installer':'VM app';const componentOption=element('option',component);componentOption.value=deploymentTarget;append(buildComponent,componentOption);buildComponent.value=deploymentTarget;buildComponent.disabled=true;
              const mode=document.createElement('select');mode.setAttribute('aria-label','Desktop build mode');
              for(const [value,label]of [['managed-shell','Managed VM shell'],['managed-runtime','Managed VM runtime'],['native','Standard native installer']]){const option=element('option',label) as HTMLOptionElement;option.value=value;append(mode,option);}restoreSelection(mode);
              const baseline=document.createElement('select');baseline.setAttribute('aria-label','Native baseline release');
              const updateBaseline=()=>{const previous=baseline.value;baseline.replaceChildren();const platform=team.devices.find(d=>d.deviceId===buildTarget.value)?.platform;for(const r of releases.filter(r=>r.deploymentTarget!=='host-controller'&&r.buildMode!=='managed-runtime'&&platform&&r.build?.modes[platform]==='full')){const option=element('option',releaseLabel(r)) as HTMLOptionElement;option.value=r.id;append(baseline,option);}if(Array.from(baseline.options).some(o=>o.value===previous))baseline.value=previous;restoreSelection(baseline);const host=buildComponent.value==='host-controller';mode.style.display=host?'none':'';baseline.style.display=!host&&mode.value==='managed-runtime'?'':'none';};
              const build=button('Build selected revision',async()=>command({action:'build',sha:select.selectedOptions[0]?.dataset.sha||select.value,deviceId:buildTarget.value,deploymentTarget:buildComponent.value as 'guest-desktop'|'host-controller',...(buildComponent.value==='host-controller'?hostBuildInputs(buildTarget.value,select.selectedOptions[0]?.dataset.sha||select.value):{buildMode:mode.value as 'native'|'managed-shell'|'managed-runtime',...(mode.value==='managed-runtime'?{baselineReleaseId:baseline.value}:{})})}));
              const updateBuild=()=>{updateBaseline();build.disabled=!policy.deployEnabled||!source?.commits.length||!buildTarget.value||desktopJobs.some(j=>['build','canary','promote'].includes(j.action)&&['queued','running','dispatching','uncertain'].includes(j.state)&&j.deviceIds.includes(buildTarget.value))||(buildComponent.value==='host-controller'?!hostBuildProducer(buildTarget.value,select.selectedOptions[0]?.dataset.sha||select.value):mode.value==='managed-runtime'&&!baseline.value);};buildTarget.addEventListener('change',updateBuild);mode.addEventListener('change',updateBuild);buildComponent.addEventListener('change',updateBuild);select.addEventListener('change',updateBuild);updateBuild();build.className='primary';
              append(sourceRoot,buildComponent,buildTarget,mode,baseline,element('small',hostPage?'Build the shared signed customer installer for the original physical hosts. The existing VMs and enrollment are preserved.':'Mac VM shells stay signed and skip notarization; VM runtime builds deliver signed application code against an enrolled shell.'),build);
            }

            const teamPanel=element('details',undefined,'team-panel') as HTMLDetailsElement;teamPanel.dataset.panel=flow.id+'-'+channel+'-team';teamPanel.open=expanded.has(teamPanel.dataset.panel);const teamSummary=element('summary');teamSummary.setAttribute('aria-label',team.name+' agents');append(teamSummary,element('strong',team.name),element('span',team.devices.length+(team.devices.length===1?' device':' devices'),'status'));append(teamPanel,teamSummary);append(card,teamPanel);const teamBody=element('div',undefined,'team-body');append(teamPanel,teamBody);
            const target=deviceSelector(team.devices,channel+' deployment target');restoreSelection(target);append(teamBody,target);
            const candidate=document.createElement('select');candidate.setAttribute('aria-label',channel+' release candidate');
            for(const release of releases){const option=element('option',releaseLabel(release)) as HTMLOptionElement;option.value=release.id;append(candidate,option);}
            restoreSelection(candidate);
            const deploy=button(channel==='canary'?'Deploy':'Promote',async()=>{if(channel==='canary'||await askOperator('Promote this exact candidate to the selected production devices?'))await command({action:channel==='canary'?'canary':'promote',releaseId:candidate.value,deploymentTarget:releases.find(release=>release.id===candidate.value)?.deploymentTarget??'guest-desktop',...(target.value?{deviceId:target.value}:{})});});
            const updateDeploy=()=>{const release=releases.find(r=>r.id===candidate.value);const targets=team.devices.filter(d=>target.value?d.deviceId===target.value:!!release?.build?.modes?.[d.platform]);const supported=targets.length>0&&targets.every(d=>!!release?.build?.modes?.[d.platform]);deploy.disabled=!candidate.value||!supported||!policy.deployEnabled||channel==='production'&&!canaryVerified(candidate.value);deploy.title=supported?'Targets devices matching the candidate platforms':'Select a candidate for this device platform';};candidate.addEventListener('change',updateDeploy);target.addEventListener('change',updateDeploy);updateDeploy();const controls=element('div',undefined,'deploy-controls');append(controls,candidate,deploy);append(teamBody,controls);
            for(const device of team.devices){const inv=data.inventory.find(i=>i.deviceId===device.deviceId);const observation=data.observations?.find(o=>o.deviceId===device.deviceId);const hasInventory=inv&&inv.observedAt!==null;const known=hasInventory&&fresh(inv.observedAt)&&(!observation||observation.status==='available');
              const agent=element('details',undefined,'device');agent.dataset.deviceId=device.deviceId;agent.dataset.panel=flow.id+'-'+channel+'-'+device.deviceId;agent.open=expanded.has(agent.dataset.panel);
              const title=element('summary');title.setAttribute('aria-label',device.name+' details');const status=observation?.status==='unavailable'?'Needs attention':known?'Live sample':'Unknown';append(title,element('strong',device.name),element('span',status,'status'));const d=element('div',undefined,'device-body');append(d,element('small',(device.platform==='mac'?'macOS':'Windows')+' · '+device.host));append(agent,title,d);append(teamBody,agent);
              const hostInstall=hostJobs.find(job=>job.deploymentTarget==='host-controller'&&job.state==='succeeded'&&job.hostControllerReceipts?.[device.deviceId])?.hostControllerReceipts?.[device.deviceId];if(hostInstall)append(d,element('p','Host controller '+hostInstall.installedVersion+' · '+hostInstall.sourceCommit.slice(0,12)+' · '+hostInstall.nativeSignatureAdmitted,'mono'),element('small','Shared installer admitted. VM and enrollment preserved; desktop and model acceptance are separate.'));
              const healthSamples=[inv&&'health' in inv?inv.health:undefined,observation?.health].filter((h):h is NonNullable<typeof h>=>!!h).sort((a,b)=>b.checkedAt-a.checkedAt);
              const health=healthSamples[0];const healthFresh=health&&fresh(health.checkedAt);const aliasFresh=health&&fresh(health.publicAliasCheckedAt);const aliasVerified=!!healthFresh&&!!aliasFresh&&health.publicAliasHealthy===true&&health.publicAliasGenerationId===health.activeGenerationId;
              const shownHealth=healthFresh&&health.state==='unhealthy'?'unhealthy':healthFresh&&health.state==='healthy'&&aliasVerified?'healthy':'unknown';
              const publicAlias=aliasVerified?'verified · '+(health?.publicAliasGenerationId||'revision unavailable'):health?.publicAliasHealthy===false&&aliasFresh?'failed':health?.publicAliasHealthy===true&&aliasFresh?'revision mismatch':'unknown';
              append(d,element('p',healthFresh?'App '+shownHealth+' · Public route '+publicAlias+' · Controller '+(health.supervisorReachable?'reachable':'unavailable')+' · Main '+(health.mainHealthy===null?'unknown':health.mainHealthy?'healthy':'failed')+' · Remote '+(health.remoteHealthy===null?'unknown':health.remoteHealthy?'healthy':'failed'):'Health unknown · '+(health?'Last sample '+new Date(health.checkedAt).toLocaleString():'No health sample received'),healthFresh&&shownHealth==='unhealthy'?'device-issue':'muted'));
              if(healthFresh&&shownHealth!=='healthy')append(d,element('small',shownHealth==='unknown'?'Fresh public-route verification is missing or stale.':health.reason.replace(/-/g,' ')));
              const sdk=health?.sdk;const sdkFresh=!!healthFresh&&!!sdk&&fresh(sdk.checkedAt);
              const sdkReady=sdkFresh&&sdk.state==='ready'&&sdk.reason==='none';
              const sdkReasons:Record<string,string>={
                'configuration-missing':'The original device has no published SDK configuration. Inspect its existing controller publisher.',
                'configuration-invalid':'The original SDK publication is invalid. Repair its existing publisher; do not select another endpoint.',
                'configuration-changed':'The SDK publication changed during the probe. Refresh the device before judging readiness.',
                'endpoint-unavailable':'The configured native SDK endpoint is unavailable. Inspect the original active publisher.',
                'auth-denied':'The configured native SDK endpoint rejected its credential. Repair the original controller publication.',
                'timeout':'The configured native SDK handshake timed out. Inspect the existing runtime before retrying any work.',
                'protocol-invalid':'The configured endpoint did not return a valid SDK handshake. Inspect its original publication.',
                'transport-unsupported':'The configured XPC transport has no handshake-only probe. No alternate transport was tried.',
                'probe-unavailable':'The loaded collector has not verified native SDK authentication.'
              };
              append(d,element('p',sdkReady?'Native SDK · Authenticated handshake accepted · '+sdk.transport+' · '+sdk.durationMs+' ms':sdkFresh?'Native SDK · '+sdk.state+' · '+sdkReasons[sdk.reason]:'Native SDK · Unknown · Refresh the device to obtain a current handshake.',sdkReady?'muted':'device-issue'));
              append(d,element('small','SDK readiness is diagnostic and does not change deployment job success. After collector adoption, require explicit post-install acceptance: authenticated handshake, audited tool execution and loaded fixes.'));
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

              const reasons:Record<string,string>={'inventory-endpoint-missing':'Supervisor inventory endpoint is missing. The running controller needs an update.','host-key-rejected':'Registered host key verification failed.','ssh-authentication-failed':'SSH authentication failed.','device-identity-mismatch':'Device identity verification failed.','transport-timeout':'Device inventory probe timed out.','guest-control-failed':'Guest supervisor could not be inspected.','collector-not-configured':'This device has no collector connection. No health or runtime count is assumed.','windows-vm-not-running':'The original Windows VM is not running. Recover it on its registered physical host.','windows-vm-integration-unavailable':'The original Windows VM integration service is unavailable. Recover its host/guest connection before trying guest SDK actions.','windows-vm-preflight-unavailable':'The original Windows VM preflight could not be verified. Inspect its registered host; no credential retry or alternate guest is assumed.'};
              if(observation&&observation.reason!=='none')append(d,element('p',reasons[observation.reason]+' Last attempt '+new Date(observation.checkedAt).toLocaleString()+'.','device-issue'));
              if(hasInventory)append(d,element('small',(known?'Observed ':'Last successful inventory ')+new Date(inv.observedAt).toLocaleString()+(!known?' · Current runtime state is unknown; revisions, counts and PIDs may have changed.':'')));
              else append(d,element('small','No successful inventory received.'));

              const runtimes=element('div',undefined,'runtime-list');append(d,runtimes);
              if(hasInventory&&'generations' in inv){
                for(const generation of inv.generations.filter(g=>g.live||g.rollbackAvailable)){
                  const runtime=element('div',undefined,'runtime-row');const identity=element('div');const observedState=generation.id===inv.activeGenerationId?'serving':generation.live?'running · '+generation.status:'retained for rollback';append(identity,element('strong',generation.gitCommit?.slice(0,12)||'Revision unknown','mono'),element('small',(known?'Observed '+new Date(inv.observedAt).toLocaleTimeString()+' · ': 'Last observed '+new Date(inv.observedAt).toLocaleTimeString()+' · current state unknown · ')+observedState+' · '+(known?'PID ':'PID last observed ')+(generation.pid||'none')));append(runtime,identity);
                  if(!hostPage&&generation.rollbackAvailable&&generation.id!==inv.activeGenerationId){const rollback=button('Rollback',async()=>command({action:'rollback',deviceId:device.deviceId,generationId:generation.id,expectedActiveGenerationId:inv.activeGenerationId}));rollback.disabled=!policy.rollbackEnabled||!known;rollback.title=policy.rollbackEnabled?'Restore this revision; let current work drain':'Enable rollbacks using the transition arrow';append(runtime,rollback);const force=button('Stop current',async()=>{if(await askOperator('Rollback to this revision and stop current active work?'))await command({action:'rollback',deviceId:device.deviceId,generationId:generation.id,expectedActiveGenerationId:inv.activeGenerationId,force:true});});force.disabled=!policy.rollbackEnabled||!known;force.title='Rollback and terminate the displaced runtime';append(runtime,force);}
                  append(runtimes,runtime);
                }
                if(inv.liveRuntimeCount>1)append(runtimes,element('p',(known?'Observed '+new Date(inv.observedAt).toLocaleTimeString()+': ':'Last observed '+new Date(inv.observedAt).toLocaleTimeString()+': ')+inv.liveRuntimeCount+' runtime generations · Older revisions may be draining active work. Inspect statuses before stopping them.','device-issue'));
                if(inv.untrackedRuntimeCount)append(runtimes,element('p',(known?'Observed '+new Date(inv.observedAt).toLocaleTimeString()+': ':'Last observed '+new Date(inv.observedAt).toLocaleTimeString()+': ')+inv.untrackedRuntimeCount+' untracked runtime roots · Requires inspection','gates'));
                if(!inv.generations.some(g=>g.rollbackAvailable&&g.id!==inv.activeGenerationId))append(d,element('small','No retained rollback revision'));
              }else{append(runtimes,element('small','Refresh inventory to inspect runtime revisions.'));}
              const diagnostic=element('section',undefined,'device-diagnostics');append(diagnostic,element('h3','Runtime & recent deployment details'));
              if(hasInventory&&'generations' in inv){append(diagnostic,element('p',(known?'Observed ':'Last observed '+new Date(inv.observedAt).toLocaleString()+' · current process state unknown · ')+'Supervisor PID '+inv.supervisorPid+' · Active generation '+(inv.activeGenerationId||'none')+' · '+inv.liveRuntimeCount+' runtime roots · '+inv.untrackedRuntimeCount+' untracked','mono'));for(const g of inv.generations)append(diagnostic,element('p',g.id+' · '+g.status+' · '+(known?(g.live?'running':'stopped'):(g.live?'last observed running':'last observed stopped'))+' · PID '+(g.pid||'none')+' · '+(g.gitCommit||'revision unavailable')+(g.rollbackAvailable?' · rollback retained':''),'mono'));}
              const jobs=desktopJobs.filter(j=>j.deviceIds.includes(device.deviceId)).slice(0,5);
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
        const policy=data.policies?.find(p=>p.flowId===flow.id&&p.channel===channel)||{flowId:flow.id,channel,revision:0,deployEnabled:false,rollbackEnabled:false,autoRollbackEnabled:false,autoDeployEnabled:false,steps:[],approvals:[]};
        const stageLabel=channel==='canary'?'Staging':'Production';
        const workflows=element('section',undefined,'workflows '+channel);workflows.setAttribute('aria-label',stageLabel+' workflows');const workflowStage=stages.querySelector(channel==='canary'?'.stage:not(.production)':'.stage.production')!;workflowStage.parentNode!.insertBefore(workflows,workflowStage.nextSibling);
        const workflowHeading=element('div',undefined,'workflow-heading');append(workflowHeading,element('h3','Workflows'));append(workflows,workflowHeading);
        const addRow=(title:string,detail:string,action:HTMLButtonElement)=>{const line=element('div',undefined,'workflow-row');const panel=element('details',undefined,'workflow-panel') as HTMLDetailsElement;panel.dataset.panel=flow.id+'-'+channel+'-'+title;panel.open=expanded.has(panel.dataset.panel);append(panel,element('summary',title));const description=element('div');append(description,element('p',detail,'muted'));append(panel,description);append(line,panel,action);append(workflows,line);return description;};
        const deployment=flow.id==='desktop'?deploymentFor(channel):observedJobs.find(j=>j.action==='resource-release'&&!j.compileOnly&&j.flowId===flow.id&&j.channel===channel);
        const children=workflowSteps(deployment?.state==='cancelled'?undefined:deployment);
        const candidate=releases.find(j=>j.id===deployment?.releaseId),modes=Object.values(candidate?.build?.modes??{});
        const runtimeUpdate=modes.length>0&&modes.every(mode=>mode==='runtime');
        if(flow.id==='desktop')append(workflowHeading,element('small',runtimeUpdate?'Retired code-only candidate · Build a native installer':deployment?.state==='queued'?'Automatic · Deployment waits for every workflow':'Run automatically before deployment'));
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
          if(action==='maintenance'&&!bypass&&deployment?.state==='queued'){
            const id=job.deviceIds[0],stored=data.inventory.find(i=>i.deviceId===id),observed=data.observations?.find(o=>o.deviceId===id)?.computerMetrics;
            const current=stored&&'computerMetrics' in stored?stored.computerMetrics:undefined;
            const metrics=observed&&(!current||observed.sampledAt>current.sampledAt)?observed:current;
            if(metrics&&fresh(metrics.sampledAt)&&metrics.diskFreeBytes!==null&&metrics.diskFreeBytes<50e9)append(line,button('Bypass capacity target',async()=>{
              const reason=await askOperator('Reason for a release-scoped capacity exception for '+name+'. Native approvals and deployment checks remain enforced:',true);if(!reason?.trim())return;
              await control({action:'bypass-capacity',flowId:'desktop',channel,expectedRevision:deployment.workflowPolicyRevision??policy.revision,deploymentId:deployment.id,workflowId:job.id,reason:reason.trim()});
            }));
          }
          if(failed&&!bypass&&deployment?.state==='queued')append(line,button('Retry',async()=>{
            await control({action:'retry-workflow',flowId:'desktop',channel,expectedRevision:deployment.workflowPolicyRevision??policy.revision,deploymentId:deployment.id,workflowId:job.id,reason:'Retry requested from Pipeline'});
          }),button('Bypass failure',async()=>{
            const reason=await askOperator('Reason for bypassing '+name+' '+action+' failure:',true);if(!reason?.trim())return;
            await control({action:'bypass-workflow',flowId:'desktop',channel,expectedRevision:deployment.workflowPolicyRevision??policy.revision,deploymentId:deployment.id,workflowId:job.id,reason:reason.trim()});
          }));
        }};
        if(flow.id==='desktop'){
          const verifiedDeploymentFor=(deviceId:string)=>{const job=data.currentGuestDeployments?.[deviceId];return job?.buildMode!=='managed-runtime'?job:undefined;};
          const featureTarget=document.createElement('select');featureTarget.setAttribute('aria-label',stageLabel+' feature verification device');
          for(const device of devicesInChannel(channel)){const option=element('option',device.name) as HTMLOptionElement;option.value=device.deviceId;append(featureTarget,option);}
          restoreSelection(featureTarget);
          const verify=button('Verify features',async()=>{const verifiedDeployment=verifiedDeploymentFor(featureTarget.value);if(!verifiedDeployment)return;const check=verifiedDeployment.featureAcceptance?.[featureTarget.value];await control({action:'verify-features',deploymentId:verifiedDeployment.id,deviceId:featureTarget.value,expectedRevision:check?.revision??0});});
          const featureDescription=hostPage?element('div'):addRow('Feature acceptance','Checks the original native deployment in its configured QA task: terminal and search, recent chats, an actual hello reply, independently reviewed artifact work, and a real signed public model request. Native control requires the exact reviewed host proof. Browser thumbnails and chat UI require a scoped review of actual original product images.',verify);if(!hostPage)append(featureDescription,featureTarget);
          const featureResult=element('div');append(featureDescription,featureResult);
          const renderFeatures=()=>{
            featureResult.replaceChildren();const verifiedDeployment=verifiedDeploymentFor(featureTarget.value);verify.disabled=!verifiedDeployment||verifiedDeployment.featureAcceptance?.[featureTarget.value]?.workerActive===true;
            if(!verifiedDeployment){append(featureResult,element('p','Waiting for a successful native deployment.','muted'));return;}
            append(featureResult,element('p','Source '+verifiedDeployment.sha+' · Deployment '+verifiedDeployment.id,'mono'));
            const check=verifiedDeployment.featureAcceptance?.[featureTarget.value];
            if(!check){append(featureResult,element('p','Not run for this original device.','muted'));return;}
            append(featureResult,element('p','Original host '+check.physicalHost+' · Generation '+check.generationId,'mono'));
            if(check.ownershipHeld)append(featureResult,element('p','Original audited execution or diagnostic terminal still owns this device. Resolve its existing outcome before deployment.','device-issue'));
            for(const [feature,gate]of Object.entries(check.gates)){
              const row=element('details'),summary=element('summary',feature.replace(/-/g,' ')+' · '+gate.state+' · '+gate.reason.replace(/-/g,' '));append(row,summary);
              if(gate.executionIds.length)append(row,element('p','Audited executions: '+gate.executionIds.join(', '),'mono'));
              if(gate.output)append(row,element('pre',gate.output,'mono'));
              if(gate.exitCode!==null)append(row,element('p','Exit status: '+gate.exitCode,'mono'));
              append(featureResult,row);
            }
          };
          featureTarget.addEventListener('change',renderFeatures);renderFeatures();
          const hostResult=element('div');
          const installedHostFor=(id:string)=>{const device=migrationDevices.find(d=>d.deviceId===id);if(!device)return undefined;const migration=hostMigrationFor(device);return migration.receipt&&!migration.changed?migration.installed:undefined;};
          const hostVerify=button('Inspect host connection',async()=>{const job=installedHostFor(featureTarget.value);if(!job)return;await control({action:'verify-host-features',deploymentId:job.id,deviceId:featureTarget.value,expectedRevision:job.hostAcceptance?.[featureTarget.value]?.revision??0});});
          const hostRow=addRow('Host to VM control','Uses the installed original host and canonical guest task. Native actions require the original host Console, existing tool permissions and approvals. Inspect original outcomes after an uncertain request.',hostVerify);if(hostPage)append(hostRow,featureTarget);append(hostRow,hostResult);
          const nativeBridge=()=>(window as unknown as {electronAPI?:{customerHost?:{getConnectionState:(binding?:unknown)=>Promise<{version:number;state:string;capabilities?:{diagnosticBinding:number;controlTransportEpoch:number};diagnosticTargetReady?:boolean}>;request:(r:unknown)=>Promise<{status:number;bodyBase64:string}>}}}).electronAPI?.customerHost;
          const renderHost=()=>{
            hostResult.replaceChildren();const job=installedHostFor(featureTarget.value),check=job?.hostAcceptance?.[featureTarget.value];hostVerify.disabled=!job||check?.workerActive===true;
            if(!job){append(hostResult,element('p','Waiting for a successful signed host installer deployment.','muted'));return;}
            append(hostResult,element('p','Installed host source '+job.sha+' · Deployment '+job.id,'mono'));
            if(!check){append(hostResult,element('p','Not inspected for this original host and guest.','muted'));return;}
            append(hostResult,element('p','Guest account '+(check.runtimeAccount??'not yet verified'),'mono'));
            if(check.promptAuthorization)append(hostResult,element('p','Native prompt '+check.promptAuthorization.kind+' · Origin '+check.promptAuthorization.originatingExecutionId+' · '+check.promptAuthorization.operationDescription+' · Authorization: '+check.promptAuthorization.authorization,'mono'));
            append(hostResult,element('p','Guest source '+check.guestSource+' · Generation '+check.guestGenerationId,'mono'));
            const currentGuest=data.currentGuestDeployments?.[check.deviceId],sameGuest=currentGuest?.id===check.guestDeploymentId;
            if(currentGuest&&!sameGuest){
              append(hostResult,element('p','A newer original guest is installed. Archive the previous control check and start fresh native intents before reviewing this guest.','device-issue'));
              const renew=button('Start control check for current guest',async()=>{await control({action:'renew-host-features',deploymentId:job.id,deviceId:check.deviceId,expectedRevision:check.revision,guestDeploymentId:currentGuest.id});});
              renew.disabled=check.workerActive||check.ownershipHeld||Object.values(check.steps).some(step=>step.phase==='attempted');append(hostResult,renew);
            }

            if(check.ownershipHeld)append(hostResult,element('p','An original action or owned terminal remains unresolved. Inspect its recorded ID; do not repeat it.','device-issue'));
            for(const [name,g]of Object.entries(check.gates)){const detail=element('details');append(detail,element('summary',name.replace(/-/g,' ')+' · '+g.state+' · '+g.reason.replace(/-/g,' ')));if(g.output)append(detail,element('pre',g.output,'mono'));if(g.exitCode!==null)append(detail,element('p','Exit status '+g.exitCode,'mono'));append(hostResult,detail);}
            for(const record of check.evidence?.guest.records??[]){const d=element('details');append(d,element('summary',record.toolName+' · '+record.state),element('p','Execution '+record.executionId,'mono'));if(record.imageAssetUri)append(d,element('p','Original Console image: '+record.imageAssetUri+' · SHA256 '+record.imageSha256,'mono'));if(record.output)append(d,element('pre',record.output,'mono'));append(hostResult,d);}
            const steps=['native-discover','native-target','native-click','native-type','terminal-open','terminal-view','terminal-close','reconnect-target','reconnect-click','reconnect-type','native-prompt-before','native-prompt-resolve','native-prompt-after'] as const;
            const step=steps.find(s=>check.steps[s].phase==='prepared'),prior=step?steps.slice(0,steps.indexOf(step)):[];
            if(step){
              const execute=button('Run '+step.replace(/-/g,' '),async()=>{
                const bridge=nativeBridge();if(location.origin!=='https://console.aglit.ai'||!bridge||!check.scope)throw Error('Open Pipeline in this original host Console with its authenticated canonical task.');
                let code:string|null=null;const terminal=step.startsWith('terminal-');
                if(!terminal){code=step==='native-discover'?'await cua.getState();':await askOperator('Use the native documentation returned by the original discovery. Enter one scoped native call for '+step+'. Use the same disposable target, and include its resulting original screenshot. The reconnect-target step reconnects only this original host control transport. WebRTC viewer continuity is a separate live gate. This records intent and invokes the ordinary tool; it does not approve it.',true,'Native call');if(code===null)return;if(code.length>16000)throw Error('Native call is too large');}
                const hash=code===null?null:Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256',new TextEncoder().encode(code)))).map(v=>v.toString(16).padStart(2,'0')).join('');
                const readiness=await bridge.getConnectionState({deviceId:check.deviceId,deviceFingerprint:check.deviceFingerprint,hostSource:check.hostSource,executionId:check.steps[step].executionId,reconnect:step==='reconnect-target'});
                if(readiness.version!==1||readiness.state!=='ready'||readiness.capabilities?.diagnosticBinding!==1||readiness.capabilities.controlTransportEpoch!==1||readiness.diagnosticTargetReady!==true)throw Error('The installed original host has not loaded verified diagnostic binding and transport observation support. No action was attempted.');
                const result=await api('control',{action:'attempt-host-feature',requestId:crypto.randomUUID(),deploymentId:job.id,deviceId:check.deviceId,expectedRevision:check.revision,step,codeSha256:hash}) as {job:Job};
                const admitted=result.job.hostAcceptance![check.deviceId],scope=admitted.scope!,executionId=admitted.steps[step].executionId,windowId='aglit-host-check-'+admitted.deploymentId+'-'+admitted.deviceId,marker='AGLIT_HOST_AUDIT_'+admitted.deploymentId+'_'+admitted.deviceId;
                const terminalCommand=migrationDevices.find(d=>d.deviceId===featureTarget.value)?.platform==='win'?"Write-Output '"+marker+"'; $aglitStatus=$?; if($aglitStatus){Write-Output 'COMMAND_EXIT_STATUS=0'}else{Write-Output 'COMMAND_EXIT_STATUS=1'}":"printf '%s\\n' '"+marker+"'; aglit_status=$?; printf 'COMMAND_EXIT_STATUS=%s\\n' \"$aglit_status\"";
                const args=terminal?{action:step.slice(9),windowId,...(step==='terminal-open'?{name:'Host VM acceptance',command:terminalCommand}:{})}:{action:'execute',code,title:'Pipeline host VM '+step};
                // No retry. The backend intent and native bridge O_EXCL receipt keep
                // this exact execution pending even if renderer delivery is lost.
                try{const native=await bridge.request({version:1,diagnosticBinding:{deviceId:admitted.deviceId,deviceFingerprint:admitted.deviceFingerprint,hostSource:admitted.hostSource,executionId,reconnect:step==='reconnect-target'},operationId:'executeAgentTool',pathParams:{agentId:scope.agentId},query:{},body:{jsonrpc:'2.0',id:executionId,method:'tools/call',params:{name:terminal?'p1_terminal':'p1_codex_computer',arguments:{...args,x_aglit_ai_tool_reason:'Verify the existing Pipeline host connection',x_aglit_ai_risk_score:0}},context:{agentId:scope.agentId,sessionId:scope.sessionId},_meta:{sessionId:scope.sessionId,conversationSessionId:scope.sessionId,requestedToolExecutionId:executionId,useDesktopApprovals:true}}});message.textContent='Original request returned HTTP '+native.status+'. This is not acceptance.';
                  try{const bytes=Uint8Array.from(atob(native.bodyBase64),c=>c.charCodeAt(0)),wire=JSON.parse(new TextDecoder().decode(bytes)),content=wire?.result?.content;if(Array.isArray(content)){const texts=content.filter((v:unknown)=>Boolean(v)&&typeof v==='object'&&(v as {type?:string}).type==='text').map((v:{text?:unknown})=>typeof v.text==='string'?v.text:'');append(message,element('pre',texts.join('\n').slice(0,32768),'mono'));const image=content.find((v:unknown)=>Boolean(v)&&typeof v==='object'&&(v as {type?:string}).type==='image') as {data?:unknown;mimeType?:unknown}|undefined;if(image&&typeof image.data==='string'&&image.data.length<=4194304&&/^[A-Za-z0-9+/]*={0,2}$/.test(image.data)&&['image/png','image/jpeg'].includes(String(image.mimeType))){const preview=element('img');preview.alt='Original native result from the selected VM';preview.style.maxWidth='100%';preview.src='data:'+image.mimeType+';base64,'+image.data;append(message,preview);}}}catch{append(message,element('p','Inspect the original execution in its canonical task.'));}}catch{message.textContent='Original request outcome is unconfirmed. Inspect execution '+executionId+'; do not repeat it.';}await refresh();
              });
              execute.disabled=!sameGuest||step.startsWith('native-prompt-')&&(!check.promptAuthorization||!check.evidence?.guest.originatingAudit||check.evidence.guest.originatingAudit.approvalPending)||!nativeBridge()||location.origin!=='https://console.aglit.ai'||check.workerActive||check.gates['original-guest'].state!=='verified'||prior.some(s=>check.steps[s].phase!=='observed');append(hostResult,execute);
            }
            if(!nativeBridge()||location.origin!=='https://console.aglit.ai')append(hostResult,element('p','Run native steps from https://console.aglit.ai/pipeline in the installed original host app. Results remain readable here.','muted'));
            if(!check.promptAuthorization){const authorize=button('Bind authorized VM security prompt',async()=>{const text=await askOperator('Record the originating requested operation in this exact guest task and its user authorization. Enter JSON with originatingExecutionId, kind (windows-uac, macos-keychain, macos-permission), operationDescription, authorization. This never approves an Aglit tool request or changes UAC/TCC/security controls.',true,'Native prompt authorization');if(text===null)return;const input=JSON.parse(text) as Record<string,unknown>;if(Object.keys(input).sort().join(',')!=='authorization,kind,operationDescription,originatingExecutionId')throw Error('Closed native prompt authorization fields required');await control({action:'authorize-host-prompt',deploymentId:job.id,deviceId:check.deviceId,expectedRevision:check.revision,...input});});authorize.disabled=check.workerActive||!check.scope;append(hostResult,authorize);}
            const review=button('Review visible control outcomes',async()=>{const note=await askOperator('Inspect the original before/after screenshots in the canonical guest task: screen, exact disposable target, visible click, typed text, and the same target after disconnect/reconnect. For a bound native security prompt, inspect its exact originating operation, before/after prompt frames, and resulting operation state. Describe the actual visible changes. This review does not approve a native tool request.',true,'Visible result review');if(note===null)return;await control({action:'review-host-features',deploymentId:job.id,deviceId:check.deviceId,expectedRevision:check.revision,executionIds:['native-target','native-click','native-type','reconnect-target','reconnect-click','reconnect-type',...(check.promptAuthorization?['native-prompt-before','native-prompt-resolve','native-prompt-after']:[])].map(s=>check.steps[s as keyof typeof check.steps].executionId),decision:'verified',reason:note});});review.disabled=!sameGuest||check.workerActive||['native-target','native-click','native-type','reconnect-target','reconnect-click','reconnect-type',...(check.promptAuthorization?['native-prompt-before','native-prompt-resolve','native-prompt-after']:[])].some(s=>check.steps[s as keyof typeof check.steps].phase!=='observed');append(hostResult,review);
            const guestCheck=currentGuest?.featureAcceptance?.[check.deviceId];
            if(sameGuest&&currentGuest&&guestCheck)for(const feature of ['browser-thumbnails','chat-ui'] as const){
              const inspect=button(feature==='chat-ui'?'Review chat UI proof':'Review browser thumbnail proof',async()=>{
                const criterion=feature==='chat-ui'?'Open this exact QA chat on the actual Aglit UI. Inspect its real user message and finalized assistant reply, and the original before/after/reconnected native frames. Describe the visibly rendered messages, correct selected employee/task, and successful UI interaction.':'Inspect a decoded real browser thumbnail on the actual Aglit UI, then its opened original browser surface in the same target. Describe the visible thumbnail content, matching opened page, and successful selection shown by the original before/after/reconnected native frames.';
                const note=await askOperator(criterion+' Generic disposable-app images, links, status flags and source checks cannot pass. If the original captured target does not show this product journey, leave this check unverified and collect the correct original proof first.',true,'Review original product images');if(note===null)return;
                await control({action:'review-guest-ui',deploymentId:currentGuest.id,deviceId:check.deviceId,expectedRevision:guestCheck.revision,hostDeploymentId:job.id,expectedHostRevision:check.revision,feature,executionIds:['native-target','native-click','native-type','reconnect-target','reconnect-click','reconnect-type'].map(step=>check.steps[step as keyof typeof check.steps].executionId),decision:'verified',reason:note});
              });
              inspect.disabled=check.workerActive||guestCheck.workerActive||check.ownershipHeld||guestCheck.ownershipHeld||check.review?.decision!=='verified'||['native-screen','click-type','reconnect'].some(name=>check.gates[name as keyof typeof check.gates].state!=='verified');append(hostResult,inspect);
            }
          };
          featureTarget.addEventListener('change',renderHost);renderHost();

        }
        const latest=children.find(j=>j.action==='sanity')??observedJobs.find(j=>j.action==='sanity'&&j.channel===channel&&!j.workflowForDeploy);
        const run=button('Run',async()=>{const failed=children.filter(j=>j.action==='sanity'&&j.state==='failed'&&!deployment?.workflowBypasses?.some(b=>b.workflowId===j.id));if(deployment?.state==='queued'&&failed.length){for(const step of failed)await control({action:'retry-workflow',flowId:'desktop',channel,expectedRevision:deployment.workflowPolicyRevision??policy.revision,deploymentId:deployment.id,workflowId:step.id,reason:'Retry requested from Pipeline'});}else await command({action:'sanity',channel});});run.disabled=flow.id!=='desktop'||deployment?.state==='queued'&&children.some(j=>j.action==='sanity')&&!children.some(j=>j.action==='sanity'&&j.state==='failed');
        const sanityDescription=addRow('Runtime sanity check',flow.id==='desktop'?'Identity, serving revision & runtime health · '+(latest?latest.state+' · '+new Date(latest.updatedAt).toLocaleString():'Not run'):'Resource health check · Adapter not connected',run);showGate(sanityDescription,'sanity');

        if(flow.id==='desktop'){
          const devices=devicesInChannel(channel);
          const cleanupTarget=document.createElement('select');cleanupTarget.setAttribute('aria-label',stageLabel+' cleanup device');
          for(const device of devices){const option=element('option',device.name) as HTMLOptionElement;option.value=device.deviceId;append(cleanupTarget,option);}
          restoreSelection(cleanupTarget);
          const cleanupRun=button(deployment?.state==='queued'?'Run':'Clean builds',async()=>{const step=children.find(j=>j.action==='maintenance'&&j.deviceIds.includes(cleanupTarget.value));if(deployment?.state==='queued'&&step&&workflowFailed(step))await control({action:'retry-workflow',flowId:'desktop',channel,expectedRevision:deployment.workflowPolicyRevision??policy.revision,deploymentId:deployment.id,workflowId:step.id,reason:'Retry requested from Pipeline'});else await command({action:'maintenance',channel,deviceId:cleanupTarget.value});});
          const cleanup=addRow('Device cleanup','Autopilot · Reclaim verified obsolete installs and worktrees · Keep active work and rollback revisions · Target 50 GB free',cleanupRun);append(cleanup,cleanupTarget);showGate(cleanup,'maintenance');
          const updateCleanup=()=>{cleanupRun.disabled=false;cleanupRun.textContent=deployment?.state==='queued'?'Run':'Clean builds';cleanupRun.title='Run build cleanup';cleanup.querySelectorAll('.cleanup-request').forEach(n=>n.remove());const job=observedJobs.find(j=>j.action==='maintenance'&&j.deviceIds.includes(cleanupTarget.value));if(!job)return;const receipt=job.maintenance?.[cleanupTarget.value];const outcome=job.maintenanceCompletion?.[cleanupTarget.value];cleanupRun.disabled=['queued','running'].includes(job.state);if(receipt&&(!outcome||outcome.state==='pending')&&!cleanupRun.disabled)cleanupRun.textContent='Continue cleanup';cleanupRun.title=cleanupRun.disabled?'Waiting for the existing cleanup workflow':'Run or retry this device cleanup';append(cleanup,element('p',receipt?(job.maintenanceCompletion?.[cleanupTarget.value]?'Cleanup · '+cleanupLabel(job,cleanupTarget.value):'Task requested · '+new Date(receipt.requestedAt).toLocaleString()+' · Waiting for actual device completion.'):'Request '+job.state+(job.error?' · '+job.error:''),'cleanup-request'));if(receipt)append(cleanup,element('p','Task '+receipt.taskId+' · Run '+receipt.runId,'cleanup-request mono'));};cleanupTarget.addEventListener('change',updateCleanup);updateCleanup();
        }

        const releaseSelect=document.createElement('select');releaseSelect.className='workflow-release';releaseSelect.setAttribute('aria-label',stageLabel+' workflow release');for(const release of flow.id==='desktop'?releases:observedJobs.filter(j=>j.action==='resource-release'&&j.flowId===flow.id&&(j.channel===channel||flow.id==='mobile'&&j.pairedMobileRelease)&&j.state==='queued')){const option=document.createElement('option');option.value=release.id;option.textContent=(release.listenerUpdateOnly?'listener-update · ':release.resourceId?release.resourceId+' · ':'')+releaseLabel(release);append(releaseSelect,option);}
        restoreSelection(releaseSelect);
        if(policy.steps.some(step=>step.type==='manual-qa')){const releaseRow=element('div',undefined,'workflow-row');append(releaseRow,element('strong','Release for QA'),releaseSelect);append(workflows,releaseRow);}
        for(const step of policy.steps){
          if(step.type==='not-before'){const check=button('Run',async()=>{await refresh();message.textContent=Date.now()<step.notBefore?'Waiting until '+new Date(step.notBefore).toLocaleString():'Release window is open';});addRow(step.label,(Date.now()<step.notBefore?'Waiting until ':'Satisfied · ')+new Date(step.notBefore).toLocaleString(),check);}
          else{const finish=button('Complete step',async()=>control({action:'complete-step',flowId:flow.id,channel,expectedRevision:policy.revision,releaseId:releaseSelect.value,stepId:step.id}));const description=addRow(step.label,'',finish);const status=description.querySelector('p')!;const update=()=>{const complete=policy.approvals.some(a=>a.releaseId===releaseSelect.value&&a.stepId===step.id);status.textContent=complete?'Completed for selected release':'Awaiting manual QA verification';finish.disabled=!releaseSelect.value||complete;};releaseSelect.addEventListener('change',update);update();}
        }
        addRow('Release gates',policy.steps.length+' configured steps · Deploys '+(policy.deployEnabled?'enabled':'disabled')+' · Rollbacks '+(policy.rollbackEnabled?'enabled':'disabled'),button('Configure',async()=>editTransition(policy,releases,devicesInChannel(channel),data,deploymentTarget)));
      }
      if(!hostPage&&flow.id==='desktop'){
        const panel=element('section',undefined,'workflows host-migration');panel.setAttribute('aria-label','Guest desktop continuous deployment');
        append(panel,element('h2','Guest desktop continuous deployment'),element('p','Automatic native installers use the same Source, Staging and Production transitions. Every original device retains its cleanup, native installation, post-install sanity and feature acceptance gates.','muted'));
        if(!data.desktopCd)append(panel,element('p','Guest desktop CD is unavailable in the loaded Pipeline.','device-issue'));
        else for(const platform of data.desktopCd.platforms){
          const rollout=data.desktopCd.rollouts.find(r=>r.platform===platform.platform),current=rollout?.source===data.desktopCd.desiredSource;
          const section=element('section',undefined,'resource'),heading=element('div',undefined,'resource-top');
          append(heading,element('h3',platform.platform==='mac'?'macOS':'Windows'),element('span',platform.builder==='unqualified'?'Native builder missing':!platform.canaryEnabled?'Disabled':current?rollout!.state.replace(/-/g,' '):'Waiting for source admission','status'));append(section,heading);
          append(section,element('p','Staging automatic release '+(platform.canaryEnabled?'enabled':'disabled')+' · Production '+(platform.productionEnabled?'enabled':'disabled'),'muted'));
          if(platform.reason)append(section,element('p',platform.reason,'device-issue'));
          if(rollout)append(section,element('p','Original native candidate · '+rollout.source+' · '+rollout.state+' · '+rollout.id,'mono'));
          if(rollout?.reason)append(section,element('p',rollout.reason,'device-issue'));append(panel,section);
        }
        append(panel,element('p','Enable “Automatically release changed packages” in each guest desktop transition. Manual QA, release windows, native approvals and unqualified builders remain visible blockers. No enrolled device or legacy installation is counted as a completed rollout.','muted'));append(row,panel);
      }
      if(migrationPanel)append(row,migrationPanel);
    }
    const history=document.querySelector<HTMLDetailsElement>('#history')!;const historyWasOpen=history.open;const openJobs=new Set(Array.from(history.querySelectorAll<HTMLDetailsElement>('details[open]')).map(d=>d.dataset.jobId));history.replaceChildren(element('summary','Recent '+selectedFlow.name+' executions'));history.open=historyWasOpen;
    const packageJobs=selectedFlow.id==='desktop'?desktopJobs:observedJobs.filter(j=>j.flowId===selectedFlow.id);
    const packageJobIds=new Set(packageJobs.map(j=>j.id));
    const historyJobs=[...packageJobs,...observedJobs.filter(j=>(!!j.workflowForDeploy&&packageJobIds.has(j.workflowForDeploy))||(j.action==='reconcile'&&!!j.targetJobId&&packageJobIds.has(j.targetJobId)))].filter((j,i,jobs)=>jobs.findIndex(other=>other.id===j.id)===i).sort((a,b)=>b.createdAt-a.createdAt);
    for(const job of historyJobs){
      const execution=element('details',undefined,'resource');execution.dataset.jobId=job.id;(execution as HTMLDetailsElement).open=openJobs.has(job.id);append(execution,element('summary',(job.listenerUpdateOnly?'listener-update':job.action)+' · '+(job.action==='maintenance'&&job.state==='succeeded'?'Task requested':job.state)+' · '+new Date(job.createdAt).toLocaleString()));
      append(execution,element('p','Requested revision: '+(job.sha||'Not applicable')+' · Operator: '+job.actor,'mono'),element('p','Job: '+job.id,'mono'));
      if(job.listenerUpdate)append(execution,element('p','Command listener: '+job.listenerUpdate.state+' · '+job.listenerUpdate.source+' · original PID '+(job.listenerUpdate.oldPid??'pending')+' · successor '+(job.listenerUpdate.newPid??'pending')+' · '+job.listenerUpdate.reason,'mono'));
      if(job.action==='build')append(execution,element('p','Build targets: '+job.deviceIds.map(id=>{const device=data.teams.flatMap(t=>t.devices).find(d=>d.deviceId===id);return device?device.name+' · '+device.platform:id;}).join(', '),'mono'));
      if(job.state==='queued'&&!job.workflowForDeploy){const cancel=button('Cancel queued command',async()=>{if(await askOperator('Cancel this queued command? Running operations will remain protected.'))await command({action:'cancel',targetJobId:job.id,expectedUpdatedAt:job.updatedAt});});append(execution,cancel);}
      if(!job.listenerUpdateOnly&&job.deploymentTarget!=='host-controller'&&(job.state==='uncertain'||job.state==='failed'&&job.reconciliation?.resource?.preparationState==='unsigned')&&(['build','canary','promote','rollback','permission-reset'].includes(job.action)||job.action==='resource-release'&&['testflight','google-play','public-worker','website','web-app'].includes(job.resourceId??''))){
        const reconcile=button(job.action==='resource-release'?(['public-worker','website','web-app'].includes(job.resourceId??'')?'Reconcile stopped web release':job.resourceId==='google-play'?'Check stopped Android preparation':'Check failed TestFlight preparation'):'Reconcile device outcomes',async()=>{await command({action:'reconcile',targetJobId:job.id,expectedUpdatedAt:job.updatedAt});});
        if(job.action!=='build'&&job.action!=='resource-release'&&job.deviceIds.every(id=>devicesInChannel('canary').some(d=>d.deviceId===id))){const verify=button('Verify legacy Squad controllers',async()=>{await command({action:'reconcile',targetJobId:job.id,expectedUpdatedAt:job.updatedAt,verifyLegacyController:true});});verify.disabled=!data.policies?.find(p=>p.flowId==='desktop'&&p.channel==='canary')?.deployEnabled;append(execution,verify,element('p','Guarded controller adoption checks manifests, live generation health and idle ownership. Keeps the serving runtime, publisher and sessions; refuses incompatible or busy controllers.'));}
        reconcile.disabled=observedJobs.some(j=>j.action==='reconcile'&&j.targetJobId===job.id&&['queued','running'].includes(j.state));append(execution,reconcile,element('p',job.action==='resource-release'?(['public-worker','website','web-app'].includes(job.resourceId??'')?'Read-only: checks the exact job paths and active runner. Prior publication remains unverified.':job.resourceId==='google-play'?'Read-only: checks the stopped original attempt, frozen source and empty outputs. Any retained or uncertain upload remains protected.':'Read-only: checks the exact source, retained preparation, active runner and Apple build. Retained or uncertain uploads stay protected.'):'Read-only checks. Ownership stays quarantined while any operation or device outcome is unknown.'));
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
  async function editTransition(policy:Policy,releases:Job[],devices:Array<{deviceId:string;name:string}>,snapshot:components['schemas']['PipelineSnapshot'],deploymentTarget:'guest-desktop'|'host-controller'='guest-desktop'){
    document.querySelector('dialog')?.remove();const dialog=document.createElement('dialog');const content=element('div',undefined,'dialog-content');append(dialog,content);append(document.body,dialog);
    append(content,element('p',undefined,'dialog-error'));
    append(content,element('h2',(policy.channel==='canary'?'Staging':'Production')+' transition'),element('p','Deploys and rollbacks are separate switches. Workflow approvals apply to one immutable release.','muted'));
    const toggle=(text:string,checked:boolean)=>{const label=element('label');const input=document.createElement('input');input.type='checkbox';input.checked=checked;append(label,input,document.createTextNode(text));append(content,label);return input;};
    const deploy=toggle('Enable deployments',policy.deployEnabled);const rollback=toggle('Enable rollbacks',policy.rollbackEnabled);const automatic=toggle('Automatically roll back a confirmed failed deployment',policy.autoRollbackEnabled??false);if(policy.flowId!=='desktop'){rollback.disabled=true;automatic.disabled=true;}
    const autoDeploy=toggle('Automatically release changed packages',policy.autoDeployEnabled??false);if(policy.flowId==='desktop'&&deploymentTarget==='host-controller'){autoDeploy.disabled=true;autoDeploy.parentElement!.hidden=true;}
    append(content,element('p',policy.flowId==='desktop'?deploymentTarget==='host-controller'?'Host automatic deployment uses its native recipe controls below the release stages.':'Guest desktop automatic release builds a fresh native installer, verifies the original Staging devices, and promotes the same sealed candidate. Manual QA and release windows still hold their deployments; unqualified Windows builders remain blocked.':'Requires enabled deployments and no manual QA or time gates. Existing release ownership and verified receipts still apply.','muted'));
    append(content,element('p','Requires two fresh failed app-health samples after a Pipeline deployment, an idle supervisor and a retained prior revision. The prior revision must pass native health checks before traffic changes. Active work drains normally.','muted'));
    append(content,element('h3','Programmable workflow'));
    const editor=document.createElement('textarea');editor.setAttribute('aria-label','Workflow steps JSON');editor.rows=8;editor.value=JSON.stringify(policy.steps,null,2);append(content,editor);
    const time=document.createElement('input');time.type='datetime-local';time.setAttribute('aria-label','Deployment not before time');append(content,time);
    append(content,button('Add time gate',async()=>{const timestamp=new Date(time.value).getTime();if(!Number.isFinite(timestamp))throw Error('Choose a local date and time');const steps=JSON.parse(editor.value);steps.push({id:'time-'+crypto.randomUUID(),type:'not-before',label:'Release window',notBefore:timestamp});editor.value=JSON.stringify(steps,null,2);}),button('Add manual QA',async()=>{const steps=JSON.parse(editor.value);steps.push({id:'qa-'+crypto.randomUUID(),type:'manual-qa',label:'Verify release QA'});editor.value=JSON.stringify(steps,null,2);}));
    const footer=element('div',undefined,'dialog-footer');append(footer,button('Save transition',async()=>{await control({action:'configure',flowId:policy.flowId,channel:policy.channel,expectedRevision:policy.revision,deployEnabled:deploy.checked,rollbackEnabled:rollback.checked,autoRollbackEnabled:automatic.checked,autoDeployEnabled:autoDeploy.checked,steps:JSON.parse(editor.value)});dialog.close();dialog.remove();}),button('Close',async()=>{dialog.close();dialog.remove();}));append(content,footer);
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
          cleanup.disabled=!!job&&['queued','running'].includes(job.state);
          if(cleanup.disabled)cleanup.title='Waiting for the existing cleanup workflow';append(card,cleanup);
        }
      };
      target.addEventListener('change',renderDestination);renderDestination();
      append(content,button('Refresh next environment',async()=>{snapshot=await api('snapshot') as components['schemas']['PipelineSnapshot'];renderDestination();}));
      const select=document.createElement('select');select.setAttribute('aria-label','Release for workflow');for(const r of releases){const option=document.createElement('option');option.value=r.id;option.textContent=(r.deploymentTarget==='host-controller'?'Host controller · ':'Guest desktop · ')+(r.sha?.slice(0,12)||r.id)+' · '+Object.keys(r.build?.modes||{}).join(' + ');append(select,option);}append(content,element('h3','Release actions'),select);
      for(const step of policy.steps.filter(s=>s.type==='manual-qa')){const completed=policy.approvals.some(a=>a.releaseId===select.value&&a.stepId===step.id);const finish=button('Complete: '+step.label,async()=>{await control({action:'complete-step',flowId:policy.flowId,channel:policy.channel,expectedRevision:policy.revision,releaseId:select.value,stepId:step.id});dialog.close();dialog.remove();});finish.disabled=!select.value;append(content,finish,element('small',completed?'Completed for selected release':'Awaiting manual completion'));}
      const dispatch=button(policy.channel==='canary'?'Deploy to Staging':'Promote to Production',async()=>{if(!select.value)throw Error('Build a candidate first');if(await askOperator('Request this exact release through the configured transition?')){await command({action:policy.channel==='canary'?'canary':'promote',releaseId:select.value,deploymentTarget:releases.find(release=>release.id===select.value)?.deploymentTarget??'guest-desktop',...(target.value?{deviceId:target.value}:{})});dialog.close();dialog.remove();}});dispatch.disabled=!policy.deployEnabled||!select.value;dispatch.className='primary';append(content,dispatch);
    }else append(content,element('p','This resource release adapter is not connected. Enabling its policy does not publish it.','muted'));
    dialog.showModal();
  }
  const showError=(error:unknown)=>{refreshError=error instanceof Error?error.message:'Request failed';message.textContent=refreshError;};
  // Snapshots are fetched only on opening the view, navigation, operator refresh or mutation.
  window.addEventListener('hashchange',()=>refresh().catch(showError));
  append(document.querySelector('#refresh')!,button('Refresh',()=>refresh(true)));
  void refresh().catch(showError);
}
export function pipelineShell(nonce:string){
  const specs=GENERATED_PUBLIC_API_ROUTE_SPECS;const external=(key:keyof typeof specs)=>(specs[key].target==='api'?'/api':'')+specs[key].pathTemplate;
  const routes={snapshot:external('/pipeline'),commits:external('/pipeline/commits'),command:external('/pipeline/commands'),control:external('/pipeline/controls')};
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Aglit Pipelines</title><style nonce="${nonce}">${style}</style></head><body><main><header><div><div class="eyebrow">Aglit / Release operations</div><h1><span id="pipeline-title">Pipelines</span> <span id="cd-badge" class="status good" hidden>Full CD</span></h1><p class="muted">Manage cleanup, checks and release workflows. <span id="cd-progress"></span></p></div><div class="refresh-tools"><span id="sync-state" class="sync-state" role="status">Connecting…</span><div id="refresh"></div></div></header><details id="cd-details"><summary>Continuous Deployment status</summary><ul id="cd-reasons"></ul></details><p id="message" role="status"></p><div id="source" class="source" hidden></div><div id="flows"></div><details id="history" hidden></details></main><script nonce="${nonce}">window.pipelineRoutes=${JSON.stringify(routes)};const __name=(target,value)=>Object.defineProperty(target,"name",{value,configurable:true});(${browser.toString()})(${pipelineCleanupCompleted.toString()});</script></body></html>`;
}
