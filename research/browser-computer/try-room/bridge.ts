import { RUNTIME_API_ROUTE_DEFS } from '@aglit-ai/types/generated/runtime-api-types';
import { mountRoomWorkspace, showTool } from './workspace';
import { NativeSessionStore } from '../../../packages/runtime-api/provider/session-store.cjs';
import { createMobileNativeRuntime, nativeRuntimeBase64 as encode } from '../../../packages/mobile-app/on-device-computer/nativeRuntime';
import { createNativeActivityStreams } from '../../../packages/mobile-app/on-device-computer/nativeActivityStreams';
import { createMobileNativeStreamRuntime } from '../../../packages/mobile-app/on-device-computer/nativeStreamRuntime';
import { validateNativeInput as validate } from '../../../packages/mobile-app/on-device-computer/schemaValidation';
import type { PrivateNativeRuntimeBridge, PrivateNativeRuntimeRequest } from '../../../packages/host-setup-shared/src/contracts/private-native-runtime';
import { guest, answer, examples, file, modelName, updates, invite } from './room';
import { bounds, canvas, draw } from './preview';

const uuid = () => crypto.randomUUID();
const employeeId = 'try-astra';
// A tab owns its chat history. The shared room never receives a session snapshot.
const storageKey = 'try:session:' + location.hash;
function readSession() {
  try {
    const saved = JSON.parse(sessionStorage.getItem(storageKey) || 'null');
    if (typeof saved?.deviceId === 'string' && saved.snapshot?.version === 1) return saved;
  } catch { /* Private browsing may disable session storage. */ }
  return {deviceId:uuid(),snapshot:null};
}
const {deviceId,snapshot} = readSession();
const priorChat = history.state?.aglitRemoteRouteScope?.sessionId;
if (priorChat && !snapshot?.sessions.some((entry:{conversation:{id:string}}) => entry.conversation.id === priorChat)) {
  history.replaceState({...history.state, aglitRemoteRouteScope:null}, '');
}
const allowed = new Set([
  'listAgents', 'getAgent', 'getAgentChatConfig', 'getAgentModelCatalog', 'initSession',
  'listChats', 'getChat', 'providerStreamPublic', 'stopChat', 'updateVoiceMode',
]);
const json = (value:unknown,status=200) => ({
  status, headers:{'content-type':'application/json'}, bodyBase64:encode(JSON.stringify(value)),
});

async function openRoom() {
  const model = await modelName;
  const phrases = await examples();
  const provider = model === 'Gemini Nano' ? 'gemini' : 'local';
  const state = () => ({configured:true, assistant_name:'Astra', provider_connected:true, provider, model});
  const store = await NativeSessionStore.open({
    employeeId, deviceId, state, uuid,
    persistence:{
      async load() {return snapshot;},
      async save(snapshot) {
        try { sessionStorage.setItem(storageKey, JSON.stringify({deviceId,snapshot})); }
        catch { /* The open chat can continue in memory. */ }
      },
    },
    userAuthor:() => ({kind:'user',id:deviceId,displayName:'You'}),
    runner:({sessionId},publish) => ({
      async run(message,signal) {
        try {
          return await answer(sessionId, message, signal, async (args, execute) => {
            if(guest) validate(RUNTIME_API_ROUTE_DEFS.executeOnDeviceComputerTool.requestBodySchema!,args);
            showTool(args);
            const tool = {
              id:uuid(), toolName:'mini_computer.local_tool', arguments:args, result:null,
              isError:false, timestamp:new Date(), filePath:'',
              presentation:{resolvedToolId:'mini_computer.local_tool', displayName:args.app?'Desktop':args.command ? 'Terminal' : args.action.startsWith('browser_')?'Browser':'Files'},
              metadata:{status:'executing',isExecuting:true},
            };
            await publish({type:'tool_start',tool});
            try {
              const before = args.path && args.action==='files_edit' ? file(args.path) : undefined;
              const text = await execute();
              showTool(args,text);
              if (before !== undefined) Object.assign(tool.arguments, {old_text:before,new_text:text});
              await publish({type:'tool_complete',tool:{...tool, result:{text}, metadata:{status:'completed',isExecuting:false}}});
              return text;
            } catch (error) {
              showTool(args,String(error));
              await publish({type:'tool_error',tool:{...tool, isError:true, result:{error:String(error)},metadata:{status:'error',isExecuting:false}}});
              throw error;
            }
          });
        } catch (error) {
          signal.throwIfAborted();
          return error instanceof Error ? error.message.slice(0,240) : 'Unable to finish this request.';
        }
      },
    }),
  });
  const native = createMobileNativeRuntime({
    sessions:store, state, validate, models:async () => [{id:model,name:model,provider}],
  });
  const shared = {employeeId, deviceId, uuid, encode, validate, assertSession:(id:string) => store.conversation(id)};
  const activity = createNativeActivityStreams({...shared,getFile:file,publish:(id,s) => store.publishLiveStream(id,s)});
  store.subscribe(event => activity.receive(event));
  for (const item of snapshot?.sessions ?? []) {
    activity.restore(item.conversation.id, item.conversation.toolExecutions);
  }

  const streams = createMobileNativeStreamRuntime({
    ...shared,
    assertSession(id) {
      if (id !== 'stream-only-device' && id !== 'stream-only-device-' + employeeId) store.conversation(id);
    },
    state:() => ({...bounds,name:guest?'Mini computer':'Web studio',platform:'android'}),
    publish:({sessionId,event}) => store.publishLiveStream(sessionId,event),
    async createPublisher({onIceCandidate}) {
      const peer = new RTCPeerConnection({iceServers:[]});
      const source = canvas.captureStream(4);
      const track = source.getVideoTracks()[0];
      peer.addTrack(track,source);
      peer.onicecandidate = ({candidate}) => { if (candidate?.candidate) onIceCandidate({...candidate.toJSON(),candidate:candidate.candidate}); };
      const tick = setInterval(() => canvas.getContext('2d')?.drawImage(canvas,0,0), 1000);
      return {
        async acceptOffer(offer) {
          await peer.setRemoteDescription(offer);
          const reply = await peer.createAnswer();
          await peer.setLocalDescription(reply);
          return {type:'answer' as const,sdp:reply.sdp!};
        },
        async addIceCandidate(candidate) { await peer.addIceCandidate(candidate); },
        async stop() { clearInterval(tick); peer.close(); track.stop(); },
      };
    },
  });
  const views = new Set<string>();
  let image = await draw();
  function preview(id:string) {
    streams.ensureDesktop(id);
    streams.publishDesktopFrame(id,image);
    streams.publishBrowserFrame(id,image,bounds,{name:'Website source'});
  }
  let refresh = Promise.resolve();
  updates.add(() => {
    refresh = refresh.then(async () => {
      image = await draw();
      views.forEach(preview);
    }).catch(() => console.warn('Unable to refresh the source preview'));
  });

  async function request(input:PrivateNativeRuntimeRequest) {
    const op = input.operationId;
    if (streams.handles(op)) {
      const id = input.pathParams.sessionId;
      if (id && ['getSessionLiveStreams','getLiveStreamState','startDesktopLiveStream'].includes(op) && !views.has(id)) {
        preview(id);
        views.add(id);
      }
      if (op === 'stopDesktopLiveStream') views.delete(id);
      const result = activity.readAsset(input) ?? await streams.request(input);
      if (result.bodyBase64) return {status:result.status, headers:result.headers!, bodyBase64:result.bodyBase64};
      if (result.status === 200 && op === 'getSessionLiveStreams' && input.query.includeSnapshots !== 'false') {
        Object.assign((result.body as {snapshots:object}).snapshots, activity.snapshots(id));
      }
      if (result.status === 200 && op === 'getLiveStreamState') Object.assign(result.body as object,activity.snapshots(id));
      return json(result.body,result.status);
    }
    if (!allowed.has(op)) return json({error:'Unavailable in this browser room'},403);
    const result = await native.request(input);
    if (result.status !== 200 || !['listAgents','getAgent','getAgentChatConfig','initSession'].includes(op)) return result;
    const body = JSON.parse(new TextDecoder().decode(Uint8Array.from(atob(result.bodyBase64), c => c.charCodeAt(0))));
    const agent = body.agent ?? body.agents?.[0];
    if (agent) {
      agent.examplePhrases = phrases.map(phrase => ({phrase}));
      agent.shortDescription = model + (model === 'Apple Foundation Models' ? ' on the Dev Mac' : '') + ' · Shared website files';
    }
    if (body.chatConfig) body.chatConfig.suggestedPrompts = phrases;
    if (op === 'initSession') body.provider = provider;
    return json(body);
  }
  return {native,request,streams};
}

const ready = openRoom();
const bridge:PrivateNativeRuntimeBridge & {
  mountRoomWorkspace: typeof mountRoomWorkspace;
  copyRoomLink(): Promise<void>;
} = {
  version:1, kind:'mobile',
  mountRoomWorkspace,
  copyRoomLink:() => navigator.clipboard.writeText(invite),
  async getConnectionState() { return (await ready).native.getConnectionState(); },
  onInvalidated(listener) {
    let active = true, off: (() => void) | undefined;
    void ready.then(({native}) => { if (active) off = native.onInvalidated(listener); });
    return () => {active = false; off?.();};
  },
  async request(input) {
    return (await ready).request(input);
  },
  async openStream(input,listener) {
    const {native,streams} = await ready;
    if (input.operationId === 'getRemoteDesktopWebRtcEvents') return streams.openSignaling(input,listener);
    if (!['providerStreamPublic','sessionEventsStream','activeChatsStream'].includes(input.operationId)) throw Error('Unavailable stream');
    return native.openStream(input,listener);
  },
};

// Exactly one React root, owned by NativeRuntimeConsolePage.
Object.defineProperty(window,'aglitNativeRuntime',{value:Object.freeze(bridge)});
document.documentElement.setAttribute('data-aglit-native-account-sign-in','false');
dispatchEvent(new Event('aglitMobileBridgeReady'));
