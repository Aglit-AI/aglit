import { desktop } from './desktop';
import type { ControlOnDeviceComputerWindowInput as Control } from '@aglit-ai/types/generated/runtime-api-types';
import DOMPurify from 'dompurify';
import { guest, readWeb, readerURL, files, revision, room, save, terminal, updates, modelName, type Files } from './room';

function preview(html:string, css:string) {
  const body = DOMPurify.sanitize(html, {
    ALLOWED_TAGS:'main div section article aside header footer nav h1 h2 h3 h4 h5 h6 p span b strong i em small br hr ul ol li blockquote pre code details summary button label input table thead tbody tr th td figure figcaption style'.split(' '),
    ALLOWED_ATTR:'style class id title type placeholder value checked open disabled alt width height'.split(' '),
    ALLOW_DATA_ATTR:false,
  });
  return `<!doctype html><meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; base-uri 'none'; form-action 'none'"><style>${css.replaceAll('<','\\3c ')}main.full{display:block}main.full iframe{height:100%}main.full aside{display:none}
</style>${body}`;
}

let detach: (() => void) | undefined;
const panel = document.createElement('div');
const shadow = panel.attachShadow({mode:'open'});
panel.style.cssText = 'height:100%;width:100%;box-sizing:border-box;padding:8px 12px;position:relative;z-index:2';
shadow.innerHTML = `
<style>
*{box-sizing:border-box}
section{height:100%;display:flex;flex-direction:column;background:#151821;color:#ecedf5;border:1px solid #383e4a;border-radius:14px;overflow:hidden;font:13px system-ui;container-type:inline-size}
header,nav,form{display:flex;align-items:center;gap:7px;padding:8px 12px}
header{background:#20232e;flex-wrap:wrap}
span{color:#82e8c8;font-size:12px;margin-right:auto}
button,select,input{color:inherit;font:inherit;background:#303544;border:0;border-radius:7px;padding:7px 10px;cursor:pointer}
button:hover,button[aria-pressed=true]{background:#455064}
button:disabled{opacity:.45;cursor:default}
#save{color:#112829;background:#87e6ce;font-weight:600}
main{display:grid;grid-template-columns:56% 44%;flex:1;min-height:0}
iframe{border:0;width:100%;height:100%;background:white}
aside,article{display:flex;flex-direction:column;min-width:0;min-height:0}
article{flex:1}
nav{flex-wrap:wrap}
select{min-width:0;flex:1}
textarea,pre,input{font:13px/1.65 ui-monospace,monospace}
textarea,pre{background:#11141d;color:#e3e4f4;padding:15px;margin:0;border:0;resize:none;flex:1;min-height:0;overflow:auto;white-space:pre-wrap;overflow-wrap:anywhere;tab-size:2;user-select:text}
input{cursor:text;flex:1;min-width:0}
footer{padding:6px 12px;font-size:12px;color:#bdc7de}
[hidden]{display:none}
@container(max-width:690px){main{display:flex;flex-direction:column}iframe{height:44%}aside{flex:1}header,nav{padding:5px;gap:4px}button,select{padding:6px}b{display:none}span{font-size:10px}}
main.full{display:block}main.full iframe{height:100%}main.full aside{display:none}
</style>
<section>
<header><b>Web studio</b><span></span><button id="undo">Undo</button><button id="view">Preview</button><button id="code">Code</button><button id="term">Terminal</button></header>
<main>
<iframe sandbox="" referrerpolicy="no-referrer" title="Website preview"></iframe>
<aside>
<article id="editor">
<nav><select aria-label="Project file"></select><button id="discard">Discard</button><button id="save">Save</button></nav>
<textarea aria-label="File contents" spellcheck="false" autocapitalize="off"></textarea>
</article>
<article id="shell" hidden>
<pre aria-live="polite">Browser shell · /home/mobile
Try  ls  or  sed -i 's/Sound/Surf/' index.html
Writes sync to the room. Each command starts fresh.
</pre>
<form><input placeholder="Enter command" aria-label="Terminal command" autocomplete="off"><button>Run</button></form>
</article>
</aside>
</main>
<footer role="status"></footer>
</section>`;

const get = <T extends HTMLElement = HTMLElement>(selector:string) => shadow.querySelector<T>(selector)!;
const editor = get<HTMLTextAreaElement>('textarea');
const picker = get<HTMLSelectElement>('select');
const frame = get<HTMLIFrameElement>('iframe');
const status = get('footer');
const input = get<HTMLInputElement>('input');
const log = get('pre');
let machine = 'Booting Linux…';
if (guest) {
  get('b').textContent='Mini computer';
  log.textContent='Starting Unkernel…';
  guest.then(linux=>linux.info).then(info=>{
    machine='Linux · '+info.split(' ')[2].split('\n')[0];
    log.textContent=info+'\nBusyBox · localhost:8080 · /tmp stays in this tab\n'+log.textContent!.replace('Starting Unkernel…','');
  }).catch(e=>{machine='Linux unavailable';log.textContent=String(e);}).finally(()=>refresh());
}
let model = '', path = 'index.html', base = -1, dirty = false, busy = false;
let previous:Files | undefined, current = files(), rendered = '';

let loading=0;
let served='';
const desktopURL='/chromium.mjs';
let webTask:Promise<void>|undefined;
function render() {
  if(desk) {
    const linux=get('#wayland');
    linux.hidden=!/^https?:\/\//.test(page);
    if(!linux.hidden){
      frame.hidden=true;
      get('#reader').hidden=true;
      if(served===page) return;
      served=page;
      const ticket=++loading;
      const address=page;
      const report=(message:string)=>{if(ticket===loading) status.textContent=message;};
      report('Loading Chromium…');
      webTask=import(desktopURL).then(lab=>lab.openWeb(linux,address,report));
      webTask!.catch(error=>{
        if(ticket!==loading) return;
        served='';
        report('Browser launch failed · '+String(error));
      });
      return;
    }
  }
  const reader=desk && get('#reader');
  if(reader) {
    reader.hidden=!page.startsWith('reader:');
    frame.hidden=!reader.hidden;
    if(!reader.hidden){
      if(served===page) return;
      served=page;
      const ticket=++loading;
      reader.textContent='Loading through Linux…';
      status.textContent='Linux reader · Wisp';
      readWeb(page.slice(7)).then(news=>{
        if(ticket!==loading) return;
        const wiki=page.includes('wikipedia.org');
        reader.innerHTML=wiki?'<div><b>Wikipedia</b> &nbsp; READER</div>':'<div><b>yahoo!</b> &nbsp; HEADLINES</div>';
        for(const story of news.stories){
          const a=document.createElement('a');
          const url=new URL(story.url);
          if(url.protocol!=='https:' || !url.hostname.endsWith(wiki?'.wikipedia.org':'.yahoo.com')) continue;
          a.href=url.href;
          a.target='_blank';
          a.rel='noopener noreferrer';
          a.textContent=story.title;
          reader.append(a);
        }
        status.textContent='Linux reader · Wisp · '+new Date(news.at).toLocaleTimeString()+' · Stories open in a new tab';
      }).catch(error=>{
        if(ticket!==loading) return;
        served='';
        reader.textContent='Unable to load page. '+String(error);
      });
      return;
    }
  }

  const draft = dirty ? {...current,[path]:editor.value} : current;
  const show=(html:string)=>{
    const source=/\.html?$/i.test(page) ? preview(html,draft['style.css']) :
      preview('<pre style="white-space:pre-wrap">'+html.replaceAll('&','&amp;').replaceAll('<','&lt;')+'</pre>','');
    if (source !== rendered) frame.srcdoc = rendered = source;
  };
  if(!guest || dirty) {
    loading++;
    served='';
    show(draft[page] || '');
    return;
  }
  const key=page+JSON.stringify(draft);
  if(served===key) return;
  status.textContent='Loading from Linux…';
  served=key;
  const ticket=++loading;
  guest.then(linux=>linux.page(draft,page)).then(html=>{
    if(ticket!==loading) return;
    show(html);
    status.textContent='HTTP 200 · Linux localhost:8080 · Scripts off · Shared files expire 10 min after everyone leaves';
  }).catch(error=>{
    if(ticket!==loading) return;
    served='';
    show('');
    status.textContent='Guest preview failed · '+String(error);
  });
}

function refresh() {
  const latest = files();
  if (JSON.stringify(latest) !== JSON.stringify(current)) {
    previous = room.online && base >= 0 ? current : undefined;
    current = latest;
  }
  if (!dirty) {
    base = revision() ?? -1;
    if (!Object.hasOwn(current,path)) path = 'index.html';
    picker.replaceChildren(...Object.keys(current).map(name => new Option(name,name)));
    picker.value = path;
    if (editor.value !== current[path]) editor.value = current[path];
  }
  get('span').textContent = (guest ? machine+' · ' : '') + (room.online ? room.people + ' online' : 'Offline') + ' · ' + model;
  if(desk){
    desk.add.disabled=dirty || busy || !room.online;
    desk.listing.replaceChildren(...Object.keys(current).map(name=>{
      const button=document.createElement('button');
      button.disabled=dirty || busy;
      button.textContent=name;
      button.setAttribute('aria-pressed',String(path===name));
      button.onclick=()=>{path=name;refresh();};
      return button;
    }));
  }
  picker.disabled = dirty || busy;
  editor.readOnly = busy;
  input.disabled = busy || dirty || !room.online;
  if(guest) input.placeholder=dirty?'Save or discard your draft in Files first':'Enter command';
  get<HTMLButtonElement>('#save').disabled = !dirty || busy || !room.online || base !== revision();
  get<HTMLButtonElement>('#undo').disabled = !previous || busy || dirty || !room.online;
  get<HTMLButtonElement>('#discard').disabled = !dirty || busy;
  status.textContent = dirty ? (base !== revision() ? 'Room changed. Copy your draft before discarding to load the latest files.' : 'Local preview · Save to share changes') :
    guest ? (/^(https?:|reader:)/.test(page) ? status.textContent : served ? 'Linux localhost:8080 · Scripts off · Files expire 10 min after everyone leaves' : status.textContent) : 'HTML + CSS · Scripts disabled · Files expire 10 min after everyone leaves';
  render();
}
void modelName.then(name => { model = name; refresh(); });
picker.onchange = () => {path = picker.value; refresh();};
editor.oninput = () => {dirty = editor.value !== current[path]; refresh();};
get('#discard').onclick = () => {dirty = false; refresh();};
async function commit(next:Files) {
  busy = true;
  refresh();
  try {
    await save(next,base);
    dirty = false;
    busy = false;
    refresh();
    status.textContent = 'Saved to room';
  } catch (error) {
    busy = false;
    refresh();
    status.textContent = String(error);
  }
}
get('#save').onclick = () => commit({...current,[path]:editor.value});
get('#undo').onclick = () => previous && commit(previous);
editor.onkeydown = event => {
  if ((event.ctrlKey || event.metaKey) && event.key === 's') {
    event.preventDefault();
    get('#save').click();
  }
};
function tab(shell:boolean, full = false) {
  get('main').classList.toggle('full',full);
  get('#view').setAttribute('aria-pressed',String(full));
  get('#shell').hidden = !shell;
  get('#editor').hidden = shell;
  get('#code').setAttribute('aria-pressed',String(!shell && !full));
  get('#term').setAttribute('aria-pressed',String(shell));
  if (shell && panel.isConnected) input.focus();
}
const desk=guest ? desktop(shadow,location.hash) : null;
let page='index.html';
const pages=[page];
let index=0;
function navigate(name:string, push=true) {
  const alert=get('#browser [role=alert]');
  alert.hidden=true;
  if(push && page!==name) {
    pages.splice(index+1,Infinity,name);
    index++;
  }
  page=name;
  get<HTMLInputElement>('#address input').value=/^(https?:|reader:)/.test(name)?name:'http://localhost:8080/'+(name==='index.html'?'':name);
  get<HTMLButtonElement>('#address button:first-child').disabled=index===0;
  get<HTMLButtonElement>('#address button:nth-child(2)').disabled=index===pages.length-1;
  served='';
  render();
}
if(desk) {
  get('#address button:first-child').onclick=()=>navigate(pages[--index],false);
  get('#address button:nth-child(2)').onclick=()=>navigate(pages[++index],false);
  get<HTMLFormElement>('#address').onsubmit=event=>{
    event.preventDefault();
    const raw=get<HTMLInputElement>('#address input').value.trim();
    if(raw.startsWith('reader:') && readerURL(raw.slice(7))) return navigate('reader:'+readerURL(raw.slice(7)));
    if(!Object.hasOwn(current,raw) && !/^(?:http:\/\/)?(?:localhost|127\.0\.0\.1):8080(?:\/|$)/i.test(raw)){
      try {
        const url=new URL(/^https?:\/\//i.test(raw)?raw:'https://'+raw);
        if(url.hostname.includes('.') && !url.username && !url.password) return navigate(url.href);
      } catch { /* Display the address hint below. */ }
    }
    const name=raw.replace(/^(?:http:\/\/)?(?:localhost|127\.0\.0\.1):8080\/?/i,'').replace(/^\//,'') || 'index.html';
    if(!Object.hasOwn(current,name)){
      const alert=get('#browser [role=alert]');
      alert.hidden=false;
      alert.textContent='Try yahoo.com, en.wikipedia.org/wiki/Potato or index.html.';
    } else navigate(name);
  };
  desk.add.onclick=async()=>{
    const name=prompt('New text file in /project')?.trim();
    if(!name) return;
    if(Object.hasOwn(current,name)) {status.textContent='File already exists.';return;}
    await commit({...current,[name]:''});
    if(Object.hasOwn(current,name)){path=name;refresh();editor.focus();}
  };
} else {
  get('#view').onclick = () => tab(false,true);
  get('#code').onclick = () => tab(false);
  get('#term').onclick = () => { if (dirty) status.textContent = 'Save or discard your draft first'; else tab(true); };
  tab(false,window.innerWidth < 1000);
}

export function showTool(args:{action:string;url?:string;command?:string;path?:string;app?:Control['app'];operation?:Control['operation']},output?:string) {
  if(!desk) return;
  if(args.app && args.operation){
    if(output===undefined) desk.control(args.app,args.operation);
  } else if(args.command) {
    if(output===undefined) desk.control('terminal','open');
    log.textContent=(log.textContent+(output===undefined?'\n$ '+args.command+'\n':output+'\n')).slice(-64000);
    log.scrollTop=log.scrollHeight;
  } else if(args.action.startsWith('browser_')) {
    if(output===undefined) {desk.control('browser','open');navigate(args.url && !args.url.startsWith('http://localhost:8080/') ? args.url : args.url ? new URL(args.url).pathname.slice(1) || 'index.html' : 'index.html');}
  } else {
    if(output===undefined) desk.control('files','open');
    if(!dirty && args.path && Object.hasOwn(current,args.path)){path=args.path;refresh();}
  }
}
const historyLines:string[]=[];
let cursor=0;
input.onkeydown=event=>{
  if(!historyLines.length || !['ArrowUp','ArrowDown'].includes(event.key)) return;
  event.preventDefault();
  cursor=Math.min(historyLines.length,Math.max(0,cursor+(event.key==='ArrowUp'?-1:1)));
  input.value=historyLines[cursor]||'';
};
get('#shell form').onsubmit = async event => {
  event.preventDefault();
  const command = input.value.trim();
  if (!command || input.disabled) return;
  if(historyLines.at(-1)!==command) historyLines.push(command);
  if(historyLines.length>80) historyLines.shift();
  cursor=historyLines.length;
  input.value = '';
  busy = true;
  refresh();
  log.textContent += '\n$ ' + command + '\n';
  try { const output=await terminal(command); log.textContent += output; }
  catch (error) { log.textContent += String(error); }
  if (command === 'clear') log.textContent = '';
  log.textContent = log.textContent.slice(-64000);
  log.scrollTop = log.scrollHeight;
  busy = false;
  refresh();
  input.focus();
};

export function mountRoomWorkspace(element:HTMLDivElement | null) {
  detach?.();
  if (!element) return;
  element.append(panel);
  updates.add(refresh);
  detach = () => { updates.delete(refresh); panel.remove(); };
  refresh();
}
