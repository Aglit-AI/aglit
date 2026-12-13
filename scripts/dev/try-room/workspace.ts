import DOMPurify from 'dompurify';
import { files, revision, room, save, terminal, updates, modelName, type Files } from './room';

function preview(html:string, css:string) {
  const body = DOMPurify.sanitize(html, {
    ALLOWED_TAGS:'main div section article aside header footer nav h1 h2 h3 h4 h5 h6 p span b strong i em small br hr ul ol li blockquote pre code details summary button label input table thead tbody tr th td img figure figcaption style'.split(' '),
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
let model = '', path = 'index.html', base = -1, dirty = false, busy = false;
let previous:Files | undefined, current = files(), rendered = '';

function render() {
  const draft = dirty ? {...current,[path]:editor.value} : current;
  const source = preview(draft['index.html'],draft['style.css']);
  if (source !== rendered) frame.srcdoc = rendered = source;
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
  get('span').textContent = (room.online ? room.people + ' online' : 'Offline') + ' · ' + model;
  picker.disabled = dirty || busy;
  editor.readOnly = busy;
  input.disabled = busy || dirty || !room.online;
  get<HTMLButtonElement>('#save').disabled = !dirty || busy || !room.online || base !== revision();
  get<HTMLButtonElement>('#undo').disabled = !previous || busy || dirty || !room.online;
  get<HTMLButtonElement>('#discard').disabled = !dirty || busy;
  status.textContent = dirty ? (base !== revision() ? 'Room changed. Copy your draft before discarding to load the latest files.' : 'Local preview · Save to share changes') :
    'HTML + CSS · Scripts disabled · Files expire 10 min after everyone leaves';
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
  if (shell) input.focus();
}
get('#view').onclick = () => tab(false,true);
get('#code').onclick = () => tab(false);
get('#term').onclick = () => { if (dirty) status.textContent = 'Save or discard your draft first'; else tab(true); };
tab(false,window.innerWidth < 1000);
get('form').onsubmit = async event => {
  event.preventDefault();
  const command = input.value.trim();
  if (!command || input.disabled) return;
  input.value = '';
  busy = true;
  refresh();
  log.textContent += '\n$ ' + command + '\n';
  try { log.textContent += await terminal(command); }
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
