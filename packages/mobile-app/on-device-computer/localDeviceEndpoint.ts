import type { PrivateNativeRuntimeBridge, PrivateNativeRuntimeRequest, PrivateNativeRuntimeStreamEvent } from '../../host-setup-shared/src/contracts/private-native-runtime';

/**
 * Pseudo remote-access device endpoint for this phone's own employee.
 *
 * The Console document already talks to every other employee as a device. This
 * installs `window.aglitLocalDevice` in that same document so requests addressed
 * to this phone's device id are answered by the on-device runtime in process,
 * with no relay, session token or second document. It carries only canonical
 * runtime requests and streams; setup, voice and native presentation stay with
 * the on-device computer page. Nothing here enrolls the phone for other computers.
 */
const MAX_MESSAGE = 8 * 1024 * 1024;
const MAX_CHUNK = 60 * 1024;
const MAX_BACKLOG = 256 * 1024;
const ACK_TIMEOUT_MS = 15_000;
const ID = /^(?:bootstrap|device-[0-9]{1,12})$/;

type Stream = { close?: () => void; closed: boolean };
type Packet = { id: string; seq: number; payload: PrivateNativeRuntimeStreamEvent; size: number };
type Runtime = Pick<PrivateNativeRuntimeBridge, 'getConnectionState' | 'request' | 'openStream'>;
export type LocalDeviceRuntime = Runtime;

function record(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}
function bytes(text: string) {
  let size = 0;
  for (const character of text) { const code = character.codePointAt(0)!; size += code < 128 ? 1 : code < 2048 ? 2 : code < 65536 ? 3 : 4; }
  return size;
}
const LINE_SEPARATORS = new RegExp('[' + String.fromCharCode(0x2028, 0x2029) + ']', 'g');
const literal = (value: unknown) => JSON.stringify(value).replace(LINE_SEPARATORS, character => '\\u' + character.charCodeAt(0).toString(16));

/** Same closed envelope the on-device document uses; the runtime still admits each operation. */
function validRequest(input: unknown): input is PrivateNativeRuntimeRequest {
  return record(input) && input.version === 1 && typeof input.operationId === 'string' && input.operationId.length <= 128 &&
    record(input.pathParams) && record(input.query) &&
    Object.keys(input).every(key => ['version', 'operationId', 'pathParams', 'query', 'body'].includes(key)) &&
    Object.values(input.pathParams).every(value => typeof value === 'string' && value.length <= 512) &&
    Object.values(input.query).every(value => typeof value === 'string' ? value.length <= 512
      : Array.isArray(value) && value.length <= 32 && value.every(item => typeof item === 'string' && item.length <= 512));
}

export function createLocalDeviceEndpoint(options: {
  /** Pinned Console origin. Never taken from a page or route. */
  origin: string;
  token: string;
  /** Account scope check; false revokes every call. */
  current(): boolean;
  /** The open on-device runtime, or null while the phone employee is closed. */
  runtime(): Runtime | null;
  send(script: string): void;
}) {
  const installationId = Date.now().toString(36) + '-' + Math.random().toString(36).slice(2);
  let document: string | null = null, generation = 0, sequence = 0, backlog = 0;
  let inFlight: Packet | null = null, timer: ReturnType<typeof setTimeout> | null = null;
  let queue: Packet[] = [];
  const requests = new Set<string>(), streams = new Map<string, Stream>();
  let announced: string | null = null;

  const script = `(() => {
    if(window!==window.top||location.origin!==${literal(options.origin)})return;
    const installationId=${literal(installationId)},token=${literal(options.token)};
    if(window.__aglitLocalDeviceBootstrap?.(token,installationId))return;
    window.__aglitLocalDeviceInvalidate?.();
    const documentId=Array.from(crypto.getRandomValues(new Uint8Array(16)),byte=>byte.toString(16).padStart(2,'0')).join('');
    let sequence=0,alive=true,deviceId=null;
    const pending=new Map(),streams=new Map(),invalidated=new Set();
    function post(id,method,payload){window.ReactNativeWebView.postMessage(JSON.stringify({type:'aglit-local-device',version:1,token,document:documentId,id,method,...(payload===undefined?{}:{payload})}));}
    function drop(reason){
      pending.forEach(item=>{clearTimeout(item.timer);item.reject(new Error(reason));});pending.clear();
      streams.forEach(listener=>{try{listener({type:'error'});}catch(_){}});streams.clear();
      invalidated.forEach(listener=>{try{listener();}catch(_){}});
    }
    window.__aglitLocalDeviceInvalidate=()=>{if(!alive)return;alive=false;deviceId=null;drop('Phone employee changed');};
    function closeStream(id){streams.delete(id);post(id,'close');}
    function call(method,payload){return new Promise((resolve,reject)=>{
      if(!alive){reject(new Error('Phone employee changed'));return;}
      const id='device-'+(++sequence),timer=setTimeout(()=>{pending.delete(id);post(id,'cancel');reject(new Error('Phone employee request timed out'));},60000);
      pending.set(id,{resolve,reject,timer});post('bootstrap','hello');post(id,method,payload);
    });}
    window.__aglitLocalDeviceReceive=frame=>{
      if(!alive||frame.token!==token||frame.document!==documentId)return;
      if(frame.type==='device'){
        const next=typeof frame.deviceId==='string'&&frame.deviceId?frame.deviceId:null;
        const changed=next!==deviceId;if(changed||frame.reset===true){const had=deviceId!==null;deviceId=next;if(had||frame.reset===true)drop('Phone employee changed');if(changed)window.dispatchEvent(new Event('aglit-local-device-changed'));}
        return;
      }
      if(frame.type==='event'){
        const listener=streams.get(frame.id);
        try{if(listener)listener(frame.payload);}catch(_){closeStream(frame.id);}finally{post(frame.id,'ack',{seq:frame.seq});}
        if(frame.payload.type==='end'||frame.payload.type==='error')streams.delete(frame.id);
        return;
      }
      const item=pending.get(frame.id);if(!item)return;pending.delete(frame.id);clearTimeout(item.timer);
      if(frame.type==='resolve')item.resolve(frame.payload);else item.reject(new Error(frame.message||'Phone employee request failed'));
    };
    const bridge={version:1,kind:'local-device',
      getConnectionState:()=>call('state'),
      request:input=>call('request',input),
      openStream:(input,listener)=>new Promise((resolve,reject)=>{
        if(!alive){reject(new Error('Phone employee changed'));return;}
        const id='device-'+(++sequence),timer=setTimeout(()=>{pending.delete(id);closeStream(id);reject(new Error('Phone employee stream timed out'));},60000);
        streams.set(id,listener);
        pending.set(id,{resolve:()=>resolve(()=>closeStream(id)),reject:error=>{streams.delete(id);reject(error);},timer});
        post('bootstrap','hello');post(id,'openStream',input);
      }),
      onInvalidated:listener=>{invalidated.add(listener);return()=>{invalidated.delete(listener);};}};
    Object.defineProperty(bridge,'deviceId',{enumerable:true,get:()=>alive?deviceId:null});
    Object.defineProperty(window,'aglitLocalDevice',{configurable:true,value:Object.freeze(bridge)});
    window.__aglitLocalDeviceBootstrap=(candidate,id)=>{if(!alive||candidate!==token||id!==installationId)return false;post('bootstrap','hello');return true;};
    post('bootstrap','hello');
    window.dispatchEvent(new Event('aglit-local-device-changed'));
  })();true;`;

  function inject(value: Record<string, unknown>, target = document) {
    if (!target) return;
    const serialized = literal({ ...value, token: options.token, document: target });
    if (bytes(serialized) > MAX_MESSAGE) throw new Error('Native response exceeds the bridge limit');
    options.send(`if(window===window.top&&location.origin===${literal(options.origin)})window.__aglitLocalDeviceReceive?.(${serialized});true;`);
  }
  function pump() {
    if (inFlight || !queue.length || !document) return;
    const packet = queue.shift()!; inFlight = packet;
    timer = setTimeout(() => terminate(packet.id, true), ACK_TIMEOUT_MS);
    inject({ type: 'event', id: packet.id, seq: packet.seq, payload: packet.payload });
  }
  function terminate(id: string, error = false) {
    const stream = streams.get(id);
    if (stream) { stream.closed = true; stream.close?.(); streams.delete(id); }
    for (const packet of queue) if (packet.id === id) backlog -= packet.size;
    queue = queue.filter(packet => packet.id !== id);
    if (inFlight?.id === id) {
      backlog -= inFlight.size; inFlight = null;
      if (timer) clearTimeout(timer); timer = null;
    }
    if (error) inject({ type: 'event', id, seq: ++sequence, payload: { type: 'error' } });
    pump();
  }
  function enqueue(id: string, event: PrivateNativeRuntimeStreamEvent) {
    if (!streams.has(id)) return;
    const events: PrivateNativeRuntimeStreamEvent[] = [];
    if (event.type === 'data') {
      if (event.bytesBase64.length > MAX_MESSAGE || !/^[A-Za-z0-9+/]*={0,2}$/.test(event.bytesBase64) || event.bytesBase64.length % 4) { terminate(id, true); return; }
      // Chunk on a multiple of four so every piece is valid base64 by itself.
      for (let offset = 0; offset < event.bytesBase64.length; offset += MAX_CHUNK) events.push({ type: 'data', bytesBase64: event.bytesBase64.slice(offset, offset + MAX_CHUNK) });
    } else events.push(event);
    for (const payload of events) {
      const size = bytes(JSON.stringify(payload)) + 256;
      if (size > 64 * 1024 || backlog + size > MAX_BACKLOG) { terminate(id, true); return; }
      queue.push({ id, seq: ++sequence, payload, size }); backlog += size;
    }
    pump();
  }
  function reset() {
    generation++; requests.clear();
    for (const stream of streams.values()) { stream.closed = true; stream.close?.(); }
    streams.clear(); queue = []; inFlight = null; backlog = 0;
    if (timer) clearTimeout(timer); timer = null;
  }
  /** Tell the document which device this endpoint answers for, or that it answers for none. */
  async function announce() {
    const target = document, epoch = generation, runtime = options.runtime();
    if (!target) return;
    let deviceId: string | null = null;
    if (runtime && options.current()) {
      try {
        const state = await runtime.getConnectionState();
        if (state.state === 'ready' && typeof state.deviceId === 'string' && state.deviceId) deviceId = state.deviceId;
      } catch { /* A closed runtime answers for no device. */ }
    }
    if (document !== target || generation !== epoch || options.runtime() !== runtime) return;
    announced = deviceId;
    inject({ type: 'device', deviceId }, target);
  }

  return {
    script,
    /** A new Console document must handshake again. */
    reset() { reset(); document = null; announced = null; },
    /** The on-device runtime opened, closed or was replaced. Existing calls end; the device id is republished. */
    runtimeChanged() {
      const target = document;
      reset();
      // End the document's pending calls even when no device id was published yet.
      if (target) { announced = null; inject({ type: 'device', deviceId: null, reset: true }, target); }
      void announce();
    },
    async handle(event: { nativeEvent: { url: string; data: string } }): Promise<boolean> {
      let frame: Record<string, unknown>;
      try { frame = JSON.parse(event.nativeEvent.data); } catch { return false; }
      if (!record(frame) || frame.type !== 'aglit-local-device') return false;
      try {
        if (!options.current() || new URL(event.nativeEvent.url).origin !== options.origin || bytes(event.nativeEvent.data) > MAX_MESSAGE ||
            Object.keys(frame).some(key => !['type', 'version', 'token', 'document', 'id', 'method', 'payload'].includes(key)) ||
            frame.version !== 1 || frame.token !== options.token || typeof frame.document !== 'string' || !/^[a-f0-9]{32}$/.test(frame.document) ||
            typeof frame.id !== 'string' || !ID.test(frame.id) || typeof frame.method !== 'string') return true;
        if (frame.method === 'hello') {
          if (frame.id === 'bootstrap' && frame.payload === undefined && document !== frame.document) {
            reset(); document = frame.document; announced = null;
            void announce();
          }
          return true;
        }
        if (frame.document !== document) return true;
        const id = frame.id;
        if (frame.method === 'ack') {
          if (!record(frame.payload) || Object.keys(frame.payload).join(',') !== 'seq' || inFlight?.id !== id || inFlight.seq !== frame.payload.seq) return true;
          const packet = inFlight;
          backlog -= packet.size; inFlight = null;
          if (timer) clearTimeout(timer); timer = null;
          if (packet.payload.type === 'end' || packet.payload.type === 'error') terminate(id);
          pump();
          return true;
        }
        if (frame.method === 'close' || frame.method === 'cancel') {
          if (frame.payload === undefined) { requests.delete(id); terminate(id); }
          return true;
        }
        if (!['state', 'request', 'openStream'].includes(frame.method) || requests.has(id) || streams.has(id) || requests.size + streams.size >= 32) return true;
        const epoch = generation, target = document, runtime = options.runtime();
        requests.add(id);
        const active = () => options.current() && generation === epoch && document === target && options.runtime() === runtime && requests.has(id);
        try {
          if (!runtime) throw new Error('Phone employee is not open');
          let result: unknown;
          if (frame.method === 'state') {
            if (frame.payload !== undefined) throw new Error('Unexpected state input');
            result = await runtime.getConnectionState();
          } else {
            if (!validRequest(frame.payload)) throw new Error('Invalid native request envelope');
            if (frame.method === 'request') result = await runtime.request(frame.payload);
            else {
              const stream: Stream = { closed: false }; streams.set(id, stream);
              const close = await runtime.openStream(frame.payload, value => {
                if (generation === epoch && document === target && !stream.closed) enqueue(id, value);
              });
              stream.close = close;
              if (stream.closed || !active()) close();
            }
          }
          if (active()) inject({ type: 'resolve', id, payload: result ?? null }, target);
        } catch (error) {
          terminate(id);
          if (active()) inject({ type: 'reject', id, message: error instanceof Error ? error.message.slice(0, 512) : 'Phone employee request failed' }, target);
        } finally { if (generation === epoch && document === target) requests.delete(id); }
      } catch { /* An invalid frame has no side effects. */ }
      return true;
    },
  };
}
