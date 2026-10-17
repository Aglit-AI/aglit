'use strict';
function shell(nonce){return '<!doctype html><html><head><meta name="viewport" content="width=device-width,initial-scale=1"><title>Pipeline recovery</title><style nonce="'+nonce+'">body{font:15px system-ui;max-width:850px;margin:40px auto;padding:0 20px;line-height:1.5}button,select{font:inherit;padding:10px;margin:6px 8px 6px 0}article{border:1px solid #ddd;padding:16px;margin:16px 0;border-radius:10px}small{display:block;overflow-wrap:anywhere}pre{white-space:pre-wrap}button:disabled{opacity:.5}</style></head><body><a href="/pipeline">← Pipeline</a><h1>Repair Pipeline</h1><p>This creates a separate native repair job on original Agle. The previous uncertain publication, VM tasks, and approvals stay protected. Worker publication and listener adoption have separate evidence.</p><section id="request"></section><section id="jobs"></section><button id="refresh">Refresh original outcomes</button><pre id="message" role="status"></pre><script nonce="'+nonce+'">('+browser.toString()+')()</script></body></html>';}
function browser(){
 const message=document.getElementById('message'),jobs=document.getElementById('jobs'),request=document.getElementById('request');
 const el=(tag,text)=>{const x=document.createElement(tag);if(text!==undefined)x.textContent=text;return x;};
 const csrf=()=>{const cookies=Object.fromEntries(document.cookie.split(';').map(v=>v.trim().split('=').map(decodeURIComponent)));return cookies.aglit_csrf||cookies.aglit_csrf_token||'';};
 async function api(body){const response=await fetch('/api/pipeline/native-recovery',{method:body?'POST':'GET',credentials:'same-origin',headers:body?{'Content-Type':'application/json','x-aglit-csrf-token':csrf()}:undefined,body:body?JSON.stringify(body):undefined});const value=await response.json();if(!response.ok)throw Error(value.error||'Pipeline repair unavailable');return value;}
 function button(label,action){const b=el('button',label);b.onclick=async()=>{b.disabled=true;try{message.textContent='';await action();await refresh();}catch(e){message.textContent=e.message;}finally{b.disabled=false;}};return b;}
 async function refresh(){
  const [state,response]=await Promise.all([api(),fetch('/api/pipeline',{credentials:'same-origin'})]);if(!response.ok)throw Error('Authenticated Pipeline snapshot unavailable');const snapshot=await response.json();
  request.replaceChildren();jobs.replaceChildren();
  if(!state.installed){request.append(el('p','The reviewed native recovery consumer is not installed. No repair was started.'));return;}
  request.append(el('small','Installed reviewed source '+state.source+' · '+state.physicalHost));
  const choices=snapshot.jobs.filter(j=>j.action==='resource-release'&&j.resourceId==='public-worker'&&j.state==='uncertain'&&!j.resourceReceipt),select=el('select');
  for(const job of choices){const o=el('option',job.id+' · '+String(job.sha).slice(0,12));o.value=job.id;select.append(o);}
  const create=button('Request exact-source repair',()=>{const target=choices.find(j=>j.id===select.value);if(!target)throw Error('Select the original quarantined publication');return api({action:'request',requestId:crypto.randomUUID(),source:state.source,targetJobId:target.id,expectedUpdatedAt:target.updatedAt});});
  create.disabled=!choices.length||!snapshot.policies.some(p=>p.flowId==='public-api'&&p.channel==='production'&&p.deployEnabled===true)||state.jobs.some(j=>!['verified','failed'].includes(j.state));request.append(select,create);
  for(const offer of state.publicationContinuations||[]){
   const row=el('article');row.append(el('p','Continue recovery with a new publication attempt. Both original uncertain jobs remain preserved.'),el('small','Closed native attempt '+offer.checkpoint.predecessorJobId+' · partial listener '+offer.checkpoint.listenerJobId));
   row.append(button('Request publication continuation',()=>api({action:'request-publication-continuation',requestId:crypto.randomUUID(),source:state.source,targetJobId:offer.targetJobId,expectedUpdatedAt:offer.targetUpdatedAt,publicationContinuation:offer.checkpoint})));request.append(row);
  }
  for(const job of state.jobs){const row=el('article');row.append(el('h2',job.state.replaceAll('-',' ')),el('small','Native repair '+job.id+' · source '+job.source),el('p',job.reason));
   if(job.workerExecution)row.append(el('small','Worker child '+job.workerExecution.pid+' · exit '+String(job.workerExecution.exitCode)));
   if(job.listenerJobId)row.append(el('small','Original cloud listener job '+job.listenerJobId));
   if(job.state==='requested')row.append(button('Publish reviewed recovery Worker',()=>api({action:'publish-worker',jobId:job.id,expectedRevision:job.revision})));
   if(job.state==='worker-published')row.append(button('Update original build and command listeners',()=>api({action:'update-listeners',jobId:job.id,expectedRevision:job.revision})));
   if(['worker-running','listeners-claiming','listeners-running','uncertain'].includes(job.state))row.append(el('p','Inspect this original attempt. No automatic retry, replacement, or approval is performed.'));
   jobs.append(row);
  }
 }
 document.getElementById('refresh').onclick=()=>refresh().catch(e=>message.textContent=e.message);refresh().catch(e=>message.textContent=e.message);
}
module.exports={shell};
