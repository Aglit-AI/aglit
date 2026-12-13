import { computerAppearance } from '../../../packages/mobile-app/on-device-computer/computerAppearance';
import { validateNativeInput } from '../../../packages/mobile-app/on-device-computer/schemaValidation';
import { RUNTIME_API_ROUTE_DEFS, type ControlOnDeviceComputerWindowInput as Control } from '@aglit-ai/types/generated/runtime-api-types';

type App = Control['app'];
const labels = {terminal:'Terminal', files:'Files', browser:'Browser'};
const apps = Object.keys(labels) as App[];
const icons = {
  terminal:'<rect x="3" y="3" width="58" height="58" rx="13" fill="#202833" stroke="#9aaab6"/><path d="M16 21l11 11-11 11m16 0h15" stroke="white" stroke-width="3.5" fill="none"/>',
  files:'<path fill="#9bd2f3" d="M3 16Q3 9 10 9H26L34 17H56Q62 17 62 24V48Q62 55 55 55H10Q3 55 3 48Z"/><rect x="2" y="20" width="60" height="36" rx="6" fill="#60aae1" stroke="#a4d8f6"/><path d="M7 25H57" stroke="#c2e5fc" stroke-width="2"/>',
  browser:'<circle cx="32" cy="32" r="30" fill="#eff8fb"/><circle cx="32" cy="32" r="25" fill="#168fd0"/><circle cx="32" cy="32" r="21" fill="none" stroke="white" stroke-width="4" stroke-dasharray="1 10"/><path d="M48 14L36 36L28 28Z" fill="#ff554b"/><path d="M16 50L36 36L28 28Z" fill="white"/>',
};
function launcher(app:App, home:boolean) {
  return '<button data-app="'+app+'" aria-label="Open '+labels[app]+'"><svg aria-hidden="true" viewBox="0 0 64 64">'+icons[app]+'</svg>'+(home?labels[app]:'')+'</button>';
}

export function desktop(root:ShadowRoot, identity:string) {
  const el=<T extends HTMLElement=HTMLElement>(id:string)=>root.querySelector<T>(id)!;
  const colors=computerAppearance(identity);
  const section=el('section'), stage=el('main'), screen=el('iframe'), status=el('span');
  const shell=el('#shell'), editor=el('#editor'), undo=el('#undo');
  const home=document.createElement('div');
  home.id='home';
  home.innerHTML='<div class="hills"></div><header><strong>Mini computer</strong></header><div id="apps">'+apps.map(a=>launcher(a,true)).join('')+'</div>';
  home.querySelector('header')!.append(status);
  el('header').replaceWith(home);
  const dock=document.createElement('div');
  dock.id='dock';
  dock.innerHTML=apps.map(a=>launcher(a,false)).join('')+'<time></time>';
  section.append(dock);
  const browser=document.createElement('article');
  browser.id='browser';
  browser.innerHTML='<form id="address"><button type="button" aria-label="Back" disabled>←</button><button type="button" aria-label="Forward" disabled>→</button><button aria-label="Reload page">↻</button><input aria-label="Browser address" placeholder="Enter a website or project file" spellcheck="false" value="http://localhost:8080/"><button>Go</button></form><div role="alert" hidden></div>';
  const title=document.createElement('header');
  title.innerHTML='<button aria-label="Close window">×</button><button aria-label="Minimize window">−</button><button aria-label="Toggle full screen">+</button><strong></strong>';
  const add=document.createElement('button');
  add.textContent='New file';
  el('nav').append(add,undo);
  const listing=document.createElement('div');
  listing.id='listing';
  editor.insertBefore(listing,el('textarea'));
  const reader=document.createElement('div');
  reader.id='reader';
  reader.hidden=true;
  const linux=document.createElement('div');
  linux.id='wayland';
  linux.hidden=true;
  browser.append(screen,reader,linux);
  shell.querySelector('button')!.type='submit';
  stage.replaceChildren(title,shell,editor,browser,el('footer'));
  const css=document.createElement('style');
  css.textContent=`
section{position:relative;isolation:isolate;background:${colors.sky};container-type:size}
#home{flex:1;min-height:0;position:relative;isolation:isolate;overflow:clip;background:radial-gradient(circle at 79% 31%,${colors.sun} 0 min(12cqw,18cqh),transparent calc(min(12cqw,18cqh) + 1px))}
#home:before,#home:after,#home .hills:before{content:'';position:absolute;z-index:-1;width:100%;height:110%;border-radius:14%;background:${colors.far};transform:rotate(-28deg);top:55%;left:-35%}
#home:after{background:${colors.near};transform:rotate(27deg);top:61%;left:36%}
#home .hills:before{background:${colors.foreground};transform:rotate(-13deg);top:83%;left:-14%}
header{height:40px;background:#0a1a2669;flex-wrap:nowrap}
header span{color:#dbedf7;margin:0 0 0 auto;text-align:right;font-size:clamp(10px,2.4cqw,12px)}
#apps{display:flex;flex-direction:column;padding:3cqh 20px;gap:2cqh}
[data-app]{display:grid;justify-items:center;align-content:center;gap:5px;width:80px;background:none;font-weight:500;text-shadow:0 1px 4px #0009;position:relative}
[data-app]:hover,[data-app][aria-pressed=true]{background:#d9edf526}
svg{width:clamp(35px,14cqh,60px);filter:drop-shadow(0 3px 4px #0003)}
#dock{height:52px;background:#0d1d29;display:flex;align-items:center;padding:2px 8px;gap:4px;border-top:1px solid #c3dae440}
#dock button{width:47px;height:46px;padding:0}
#dock svg{width:34px}
.running:after{content:'';position:absolute;background:#c1deeb;border-radius:50%;width:4px;height:4px;bottom:1px}
time{margin-left:auto;white-space:pre;text-align:right;font-size:12px;padding-right:6px}
main{position:absolute;inset:0 0 52px;background:#151c26;display:flex;flex-direction:column;overflow:hidden}
main.restored{inset:5% 6% calc(52px + 5%);border-radius:12px;border:1px solid #687984;box-shadow:0 15px 36px #08151e66}
main header{background:#243240;justify-content:flex-start;gap:0;padding:0 6px;flex-shrink:0}
main header strong{margin-left:10px}
#home header{overflow:hidden}
#home header strong{white-space:nowrap}
#shell pre{font-size:14px}
#shell form{border-top:1px solid #ffffff16}
main header button{background:radial-gradient(circle,var(--c) 7px,transparent 8px);color:transparent;width:29px;height:36px;padding:0;font-weight:700}
main header button:hover{color:#202833}
main header button:nth-child(1){--c:#ff6058}
main header button:nth-child(2){--c:#febc2e}
main header button:nth-child(3){--c:#29c840}
#wayland{position:relative;flex:1;overflow:hidden;min-height:0;isolation:isolate;background:#151c26}
#reader{background:#faf9fe;color:#241a3a;overflow:auto;padding:18px clamp(16px,4cqw,48px);flex:1}
#reader b{font:bold 26px system-ui;color:#6200ce;letter-spacing:-1.3px}
#reader a{display:block;color:inherit;text-decoration:none;font:650 clamp(16px,2.5cqw,22px)/1.24 system-ui;border-bottom:1px solid #ddd6ec;padding:16px 0}
#reader a:hover{color:#6200ce}
#browser iframe{flex:1;min-height:0;min-width:0;width:100%}
#browser input{font:13px system-ui}
#browser [role=alert]{padding:8px 12px;color:#ffd39a}
#editor{display:grid;grid-template-columns:minmax(130px,21%) 1fr;grid-template-rows:auto 1fr}
nav{grid-column:1/-1}
#listing{overflow:auto;padding:8px}
#listing button{display:block;text-align:left;background:none;width:100%;overflow-wrap:anywhere}
#listing button:is(:hover,[aria-pressed=true]){background:#354f67}
textarea{width:100%;height:100%}
footer{font-size:11px;max-height:50px;overflow:auto}
#shell form:before{content:'/project $';color:#97e6cb;font:13px monospace}
[hidden]{display:none!important}
@container(max-width:520px){#listing{display:none}#editor{display:flex}nav{gap:3px}nav button{font-size:12px}select{flex-basis:100%}header strong{font-size:12px}main.restored{inset:6px 6px 58px}#apps{padding-left:10px}}
@container(max-height:385px){#apps{flex-direction:row;flex-wrap:wrap;padding:12px 4px}#dock{height:44px}main{bottom:44px}#dock button{height:40px}#dock svg{width:28px}footer{padding:3px 6px}}
`;
  root.append(css);
  let active:App|null=null;
  const running=new Set<App>(),restored=new Set<App>();
  const windows={terminal:shell,files:editor,browser};
  function control(app:App,operation:Control['operation']) {
    validateNativeInput(RUNTIME_API_ROUTE_DEFS.controlOnDeviceComputerWindow.requestBodySchema!,{app,operation});
    if(operation==='minimize'||operation==='close') {
      if(operation==='close') running.delete(app);
      if(active===app) active=null;
    } else {
      active=app;
      running.add(app);
      if(operation==='restore') restored.add(app);
      if(operation==='maximize') restored.delete(app);
    }
    home.inert=!!active;
    el('#apps').hidden=!!active;
    el('#home header').style.visibility=active?'hidden':'visible';
    stage.hidden=!active;
    stage.classList.toggle('restored',!!active && restored.has(active));
    title.querySelector('strong')!.textContent=active?labels[active]:'';
    for(const id of apps) {
      windows[id].hidden=id!==active;
      const button=el('#dock [data-app="'+id+'"]');
      button.classList.toggle('running',running.has(id));
      button.setAttribute('aria-pressed',String(id===active));
      button.title=(active===id?'Minimize ':running.has(id)?'Restore ':'Open ')+labels[id];
      button.setAttribute('aria-label','Dock · '+button.title);
    }
  }
  for(const app of apps) {
    el('#apps [data-app="'+app+'"]').onclick=()=>control(app,'open');
    el('#dock [data-app="'+app+'"]').onclick=()=>control(app,app===active?'minimize':'open');
  }
  el('main header button:nth-child(1)').onclick=()=>active && control(active,'close');
  el('main header button:nth-child(2)').onclick=()=>active && control(active,'minimize');
  el('main header button:nth-child(3)').onclick=()=>active && control(active,restored.has(active)?'maximize':'restore');
  const tick=()=>{
    const now=new Date();
    el('time').textContent=now.toLocaleTimeString([],{hour:'2-digit',minute:'2-digit'})+'\n'+now.toLocaleDateString([],{month:'short',day:'numeric'});
  };
  tick();
  setInterval(tick,30000);
  control('terminal','close');
  return {control,listing,add};
}

