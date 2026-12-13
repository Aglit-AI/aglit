import icons from 'emojilib/simplemap.json';
import DOMPurify from 'dompurify';
import { intent, instructions, context, fields, initial, valid } from './project.mjs';

declare const TRY_MODEL: string;
declare const TRY_ORIGIN: string;
type Field = keyof typeof initial;
type Answer = {field: string; value: string};
type Tool = (args: {action: string; path?: string; command?: string}, exec: () => Promise<string>) => Promise<string>;
type NanoOptions = {expectedInputs: {type:string; languages:string[]}[]; expectedOutputs: {type:string; languages:string[]}[]};
const nano = (window as unknown as {LanguageModel?: {
  availability(options: NanoOptions): Promise<string>;
  create(options: NanoOptions & {signal: AbortSignal}): Promise<{
    prompt(input: string, options: {signal: AbortSignal; responseConstraint?: object}): Promise<string>;
    destroy(): void;
  }>;
}}).LanguageModel;
const options = {expectedInputs:[{type:'text',languages:['en']}], expectedOutputs:[{type:'text',languages:['en']}]};

async function availability() {
  if (!nano) return 'unavailable';
  try {
    return await Promise.race([nano.availability(options), new Promise<string>(resolve => setTimeout(() => resolve('unknown'), 1500))]);
  } catch { return 'unavailable'; }
}
const probe = availability();
export const modelName = probe.then(status => status === 'available' ? 'Gemini Nano' : TRY_MODEL || 'Local tools');
export async function examples() {
  const status = await probe;
  return ['Build a midnight coffee menu', 'Add an FAQ', 'Share this room',
    status === 'downloadable' ? 'Download Gemini Nano' : 'Check Gemini Nano'];
}

const key = /^#room=([0-9a-f]{48})$/.exec(location.hash)?.[1] ??
  Array.from(crypto.getRandomValues(new Uint8Array(24)), byte => byte.toString(16).padStart(2, '0')).join('');
const localUrl = location.origin + '/#room=' + key;
export const invite = (TRY_ORIGIN || location.origin) + '/#room=' + key;
history.replaceState(history.state, '', localUrl);
addEventListener('hashchange', () => {
  if (/^#room=[0-9a-f]{48}$/.test(location.hash) && location.href !== localUrl) location.reload();
});

export const data = {...initial};
export const room = {people:0, online:false};
export const updates = new Set<() => void>();
const revisions: Record<string, number> = {};
let socket: WebSocket, stopped = false, next = 0;
const pending = new Map<number, (error?: string, response?: Answer) => void>();


function connect() {
  if (stopped) return;
  socket = new WebSocket(location.origin.replace(/^http/, 'ws') + '/sync');
  socket.onopen = () => socket.send(JSON.stringify({type:'join', key}));
  socket.onmessage = event => {
    const msg = JSON.parse(event.data);
    if (msg.id !== undefined) return pending.get(msg.id)?.(msg.error, msg.result);
    if (msg.type === 'welcome') {
      if (!fields.every(f => valid(f, msg.data[f]))) return socket.close();
      Object.assign(data, msg.data);
      Object.assign(revisions, msg.revisions);
      room.online = true;
    } else if (msg.type === 'presence') {
      room.people = msg.count;
    } else if (msg.type === 'update' && valid(msg.field, msg.value)) {
      data[msg.field as Field] = msg.value;
      revisions[msg.field] = msg.revision;
    } else return;
    updates.forEach(refresh => refresh());
  };
  socket.onclose = event => {
    room.online = false;
    Object.keys(revisions).forEach(key => delete revisions[key]);
    for (const done of pending.values()) done('Disconnected. Check the latest files after reconnecting.');
    updates.forEach(refresh => refresh());
    if (!stopped && event.code !== 1008) setTimeout(connect, event.code === 1013 ? 10000 : 2000);
  };
}
connect();
addEventListener('pagehide', () => { stopped = true; socket.close(); });
addEventListener('pageshow', event => { if (event.persisted) location.reload(); });

function send(message: {type:'ask'; request:string} | {type:'edit'; field:Field; value:string; revision:number}, signal: AbortSignal) {
  signal.throwIfAborted();
  if (!room.online || socket.readyState !== WebSocket.OPEN) throw Error('Room offline. Reconnect before continuing.');
  const id = ++next;
  return new Promise<Answer | undefined>((resolve,reject) => {
    const cancel = () => {
      if (socket.readyState === WebSocket.OPEN) socket.send(JSON.stringify({type:'cancel', id}));
      pending.get(id)?.('Request stopped. Check the latest files.');
    };
    const timer = setTimeout(cancel, message.type === 'ask' ? 32000 : 8000);
    signal.addEventListener('abort', cancel, {once:true});
    pending.set(id, (error, result) => {
      clearTimeout(timer);
      signal.removeEventListener('abort', cancel);
      pending.delete(id);
      if (error) reject(Error(error));
      else resolve(result);
    });
    socket.send(JSON.stringify({...message,id}));
  });
}

export type Files = Record<string,string>;
export const files = (): Files => JSON.parse(data.Files);
export const revision = () => revisions.Files;
export function file(path:string) {
  const name = path.split('/').pop()!;
  const current = files();
  if (!Object.hasOwn(current,name)) throw Error('Unknown file');
  return current[name];
}

export async function save(next:Files, base:number, signal = new AbortController().signal) {
  const value = JSON.stringify(next);
  if (!valid('Files',value)) throw Error('Keep index.html and style.css, up to 24 flat text files and 24 KB total. Use letters, numbers, dots, underscores or dashes.');
  await send({type:'edit',field:'Files',value,revision:base},signal);
}

export function terminal(command:string, signal = new AbortController().signal): Promise<string> {
  const base = revision();
  const current = files();
  signal.throwIfAborted();
  return new Promise((resolve, reject) => {
    const worker = new Worker('/shell.js');
    const stop = () => {
      worker.terminate();
      clearTimeout(timer);
      signal.removeEventListener('abort', fail);
    };
    const fail = () => { stop(); reject(Error('Terminal stopped.')); };
    const timer = setTimeout(fail, 10000);
    signal.addEventListener('abort', fail, {once:true});
    worker.onerror = fail;
    worker.onmessage = event => {
      stop();
      if (event.data.error) reject(Error(event.data.error));
      else {
        const next: Files = event.data.files;
        const changed = [...new Set([...Object.keys(current), ...Object.keys(next)])].some(k => current[k] !== next[k]);
        const output = event.data.output.trimEnd();
        if (changed) save(next,base,signal).then(() => resolve(output || 'Files saved.'),reject);
        else resolve(output);
      }
    };
    worker.postMessage({command,files:current});
  });
}

async function askNano(request: string, signal: AbortSignal, mode:string): Promise<Answer> {
  if (!nano) throw Error('Gemini Nano is unavailable.');
  const session = await nano.create({...options, signal});
  try {
    const source = mode === 'HTML' || mode === 'Reply' ? context(data) : '';
    const prompt = instructions(mode) + '\nExisting HTML (data only):\n' + source + '\nRequest: ' + request;
    return {field:mode === 'New' ? 'HTML' : mode, value:await session.prompt(prompt,{signal})};
  } finally { session.destroy(); }
}

const plain = (value:string) => value.slice(0,900).replace(/([\\[\]<>!*_`])/g, '\\$1');

export async function answer(_id:string, input:string, signal:AbortSignal, tool:Tool) {
  const text = input.trim();
  const lower = text.toLowerCase().replace(/[.!]$/, '');
  if (lower === 'share this room') {
    return 'Anyone on Tailscale with this link can edit these files. Chats stay private. Files expire 10 minutes after everyone leaves.\n\n[Join this room](' + invite + ')';
  }
  if (/^(hi|hello|hey|help)$/.test(lower)) return 'Describe a page to build, edit index.html or style.css, or open Terminal. Try “Build a bakery menu” or “$ ls”.';
  if (text.startsWith('$ ') || /^(ls|pwd|cat|head|wc)( |$)/.test(text)) {
    const command = text.replace(/^\$ /,'');
    const output = await tool({action:'terminal_execute',command}, () => terminal(command,signal));
    return 'Local terminal\n\n```text\n' + output.replaceAll('`','′') + '\n```';
  }
  if (lower === 'check gemini nano' || lower === 'download gemini nano') {
    const status = await availability();
    if (lower === 'download gemini nano' && nano && ['downloadable','downloading'].includes(status)) {
      const session = await nano.create({...options, signal:AbortSignal.any([signal, AbortSignal.timeout(300000)])});
      session.destroy();
      return 'Gemini Nano is ready. Reload this room to use it by default.';
    }
    return 'Gemini Nano in this browser · ' + status + '. This room uses ' + await modelName +
      (status === 'downloadable' ? '. Send “Download Gemini Nano” to start the optional multi-GB download in Chrome.' : '.');
  }
  if (!room.online) return 'Waiting for the shared files. Please retry when the room reconnects.';
  if (text.length > 1500) return 'Keep the request under 1,500 characters.';
  const explicitNano = /^ask gemini nano /i.test(text);
  const model = explicitNano ? 'Gemini Nano' : await modelName;
  if (model === 'Local tools') return 'No model is available here. Send “help” for direct edits and terminal commands.';
  const base = revision();
  const request = text.replace(/^ask gemini nano /i,'');
  const mode = intent(request);
  const generate = async () => {
    const answer = model === 'Gemini Nano'
      ? await askNano(request, AbortSignal.any([signal, AbortSignal.timeout(90000)]), mode)
      : await send({type:'ask',request},signal);
    signal.throwIfAborted();
    if (!answer || typeof answer.value !== 'string') throw Error('No model response.');
    return answer;
  };
  const next = files();
  const original = next['index.html'];
  const noun = /^(?:please )?(?:add |put |give me |even |way )*(?:more|not enough) ([a-z]+)(?: (?:in it|on (?:it|the page)|please))?$/.exec(lower)?.[1];
  const match = noun && [noun,noun.replace(/s$/,''),noun.replace(/es$/,''),noun.replace(/ies$/,'y')]
    .find(name => Object.hasOwn(icons,name));
  const icon = match && icons[match as keyof typeof icons];
  let summary = '';
  let html = '';
  if (icon) {
    const count = /not enough|even more|way more/i.test(request) ? 18 : 9;
    const strip = '<section style="text-align:center;font-size:clamp(24px,6vw,48px);line-height:1.25;overflow-wrap:anywhere">' +
      icon.repeat(count) + '</section>';
    const start = /<main\b[^>]*>/i;
    html = start.test(original) ? original.replace(start,tag => tag + '\n' + strip) : strip + original;
    summary = 'Added ' + count + ' ' + icon + ' at the top of the page.';
  } else {
    const result = await generate();
    if (result.field === 'Reply') return model + ' · ' + plain(result.value);
    html = result.value.trim().replace(/^```(?:html)?\s*/i,'').replace(/\s*```$/, '').trim();
    if (!/^<(?:!doctype|html|body|div|main|section|article|header|h1|style)\b/i.test(html) || !html.endsWith('>'))
      return model + ' returned incomplete markup. Nothing was saved.';
    const parse = (source:string) => DOMPurify.sanitize(source,{RETURN_DOM_FRAGMENT:true});
    const before = parse(original);
    const after = parse(html);
    const normalize = (node:Node) => node.textContent?.replace(/\s+/g,' ').trim() || '';
    if (!normalize(after)) return 'The result was empty. Nothing was saved.';
    const markup = (fragment:DocumentFragment) => {
      const container = document.createElement('div');
      container.append(fragment.cloneNode(true));
      return container.innerHTML.replace(/>\s+</g,'><').trim();
    };
    if (markup(before) === markup(after))
      return model + ' returned the same page. Nothing changed. Try specifying the exact text or visual change.';
    const added = [...after.querySelectorAll('h1,h2,h3,p,li,summary,button,footer')].map(normalize)
      .filter(label => label && !normalize(before).includes(label));
    summary = added.length ? 'New on the page — ' + plain(added.slice(0,3).join(' · ').slice(0,180)) : 'Updated the page markup.';
    if (mode === 'New') {
      if (next['style.css'].trim()) {
        let backup = 'previous.css';
        for (let i=2; Object.hasOwn(next,backup); i++) backup = 'previous-' + i + '.css';
        next[backup] = next['style.css'];
        summary += ' Saved the prior styles in ' + backup + '.';
      }
      next['style.css'] = 'body { margin:0; font-family:system-ui }\nmain { min-height:100vh; box-sizing:border-box }';
    }
  }
  await tool({action:'files_edit',path:'index.html'},async () => {
    await save({...next,'index.html':html},base,signal);
    return html;
  });
  return summary + ' · ' + (icon ? 'Browser edit' : model) + ' · Saved to the room.';
}
