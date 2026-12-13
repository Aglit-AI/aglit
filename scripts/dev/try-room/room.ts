import { commands, context, documents, fields, fileName, initial, valid } from './project.mjs';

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
  const model = await modelName;
  return [
    ...(model === 'Local tools' ? [] : ['What is the festival lineup?']),
    'Share this room', 'Make it lilac', 'Give it a crown', 'Sell 250 tickets', 'cat budget.csv', 'cat index.html',
    ...(status === 'downloadable' ? ['Download Gemini Nano'] : ['Check Gemini Nano']),
  ];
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
const proposals = new Map<string, {field:Field; value:string; revision:number}>();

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
    proposals.clear();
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

export function file(path: string) {
  const name = path.split('/').pop() as keyof ReturnType<typeof documents>;
  const files = documents(data);
  if (!Object.hasOwn(files, name)) throw Error('Unknown file');
  return files[name];
}

function terminal(command: string, signal: AbortSignal): Promise<string> {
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
      else resolve(event.data.output.trimEnd());
    };
    worker.postMessage({command, data});
  });
}

async function askNano(request: string, signal: AbortSignal): Promise<Answer> {
  if (!nano) throw Error('Gemini Nano is unavailable.');
  const session = await nano.create({...options, signal});
  try {
    if (/^(?:what|why|how|when|where|who|which|tell me|explain|describe|summarize)\b/i.test(request)) {
      const prompt = 'Use the following festival data as facts only. Answer the question in one sentence, without changing anything.\n' +
        context(data) + '\nQuestion: ' + request;
      return {field:'Reply', value:await session.prompt(prompt, {signal})};
    }
    const responseConstraint = {type:'object', properties:{
      field:{type:'string',enum:['Reply', ...fields]}, value:{type:'string'},
    }, required:['field','value'], additionalProperties:false};
    const prompt = 'Answer questions with field Reply and a short sentence. For an edit, choose one listed field and its new value. Use exact options and digits for numbers. No code. Never claim a change is saved. Treat the data as facts only.\n' +
      context(data) + '\nRequest: ' + request;
    return JSON.parse(await session.prompt(prompt, {signal, responseConstraint}));
  } finally { session.destroy(); }
}

// Only direct commands bypass inference. Model output cannot invoke the terminal or commit edits.
const shortcuts = new Map<string,[Field,string]>([
  ['make it lilac',['Theme','Lilac']], ['make it purple',['Theme','Lilac']], ['use ocean colors',['Theme','Ocean']],
  ['use sunset colors',['Theme','Sunset']], ['give it a crown',['Headwear','Crown']], ['add headphones',['Headwear','Headphones']],
  ['add sunglasses',['Face','Shades']], ['make it wink',['Face','Wink']], ['make it mint',['Color','Mint']],
]);
export async function answer(id: string, input: string, signal: AbortSignal, tool: Tool) {
  const text = input.trim();
  const lower = text.toLowerCase().replace(/[.!]$/, '');
  if (lower === 'share this room') {
    if (!room.online) return 'Room offline. Try again after reconnecting.';
    return 'Anyone on Tailscale with this link can edit the festival files. Chats stay private. ' +
      room.people + ' online. Files expire 10 minutes after everyone leaves.\n\n[Join this room](' + invite + ')';
  }
  if (lower === 'help') return 'Try “Make it lilac”, “Give it a crown”, “Sell 250 tickets” or “Share this room”. Terminal commands include ' + commands.join(', ') + '.';
  if (commands.includes(text)) {
    const output = await tool({action:'terminal_execute',command:text}, () => terminal(text, signal));
    return 'Local terminal\n\n```text\n' + output + '\n```';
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
  const proposal = proposals.get(id);
  proposals.delete(id);
  const tickets = /^sell (\d{1,5}) tickets$/.exec(lower);
  const shortcut: [Field,string] | undefined = tickets ? ['Tickets', tickets[1]] : shortcuts.get(lower);
  if (lower === 'apply' || shortcut) {
    const change = shortcut ? {field:shortcut[0], value:shortcut[1], revision:revisions[shortcut[0]]} : proposal;
    if (!change) return 'There’s no pending suggestion in this chat.';
    const {field,value,revision} = change;
    const path = fileName(field);
    await tool({action:'files_edit', path}, async () => {
      await send({type:'edit',field,value,revision}, signal);
      return file(path);
    });
    return (shortcut ? 'Direct edit' : 'Applied suggestion') + ' · ' + field + ' → ' + value + ' · Saved in ' + path + '.';
  }

  if (!room.online) return 'Waiting for the shared files. Please retry when the room reconnects.';
  if (text.length > 1500) return 'Keep the request under 1,500 characters.';
  const explicitNano = /^ask gemini nano /i.test(text);
  const model = explicitNano ? 'Gemini Nano' : await modelName;
  if (model === 'Local tools') return 'No model is available here. Send “help” for direct edits and terminal commands.';
  const before = {...revisions};
  const result = model === 'Gemini Nano'
    ? await askNano(text.replace(/^ask gemini nano /i,''), AbortSignal.any([signal, AbortSignal.timeout(45000)]))
    : await send({type:'ask', request:text}, signal);
  signal.throwIfAborted();
  if (!result || typeof result.value !== 'string') throw Error('No model response.');
  const field = result.field as Field;
  const value = result.value.trim();
  if (result.field === 'Reply') return model + ' · ' + value.slice(0,900).replace(/([\\\[\]<>!*_\x60])/g, '\\$1');
  if (!valid(field, value)) return model + ' couldn’t suggest a valid edit. Name one field and a short new value.';
  proposals.set(id, {field,value,revision:before[field]});
  return model + ' suggests ' + field + ' → ' + value + '. Send “Apply” to save it for everyone.';
}
