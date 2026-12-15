import {useEffect, useRef, useState} from 'react';
import {useOAuthRealtimeVoice} from '../../../hooks/useOAuthRealtimeVoice';
import {captureVoiceMicrophone} from '../../../utils/browserVoiceMicrophone';
import {agentSettingsAction} from '../../settings/agent-settings-action';
import type {VoiceEvent} from '../../../../../desktop-app/shared/remote-media/voiceRoom';
import type {RemoteDesktopInputTransport} from './cloudflareRealtimeProtocol';

function connectRoom(channel:RTCDataChannel, leadCall:()=>void,
  status:(message:string)=>void, fail:()=>void) {
  const context = new AudioContext({sampleRate:16000});
  const mix = context.createMediaStreamDestination();
  const cursor = new Map<string,number>();
  const processors: ScriptProcessorNode[] = [];
  let mic: MediaStream | undefined;
  let joined = false, lead = false, closed = false, muted = false;
  let timeout: ReturnType<typeof setTimeout> | undefined;
  const lost = () => { if (!closed) fail(); };
  const visibility = () => { if (document.hidden) lost(); };
  const send = (type:string, pcm?:string) => {
    if (channel.readyState !== 'open') return lost();
    if (pcm && channel.bufferedAmount > 32768) return;
    try { channel.send(JSON.stringify({type,pcm})); } catch { lost(); }
  };
  // Only human tracks feed Voice. Its remote track plays locally through the
  // existing adapter and is forwarded to the other members exactly once.
  const publish = (stream:MediaStream, human:boolean) => {
    if (closed) return;
    const source = context.createMediaStreamSource(stream);
    if (human) source.connect(mix);
    const capture=context.createScriptProcessor(1024,1,1);
    processors.push(capture);
    capture.onaudioprocess = event=>{
      if (!joined || closed || (human && muted)) return;
      const pcm=Int16Array.from(event.inputBuffer.getChannelData(0),
        x=>Math.round(32767*Math.max(-1,Math.min(x,1))));
      if (!human && !pcm.some(value=>value!==0)) return;
      send(human?'roomAudio':'roomAgent', btoa(String.fromCharCode(...new Uint8Array(pcm.buffer))));
    };
    source.connect(capture);
    capture.connect(context.destination);
  };
  const listen = (event:MessageEvent) => {
    let data: VoiceEvent;
    try { data = JSON.parse(event.data); } catch { return; }
    if (data?.type === 'roomState') {
      clearTimeout(timeout);
      joined = true;
      status(data.count+' connected · '+(data.ready?'Voice live':'Connecting Voice…'));
      if (data.lead && !lead) {
        lead=true;
        leadCall();
      }
    } else if (joined && (data?.type === 'roomAudio' || data?.type === 'roomAgent')) {
      const samples = new Int16Array(Uint8Array.from(atob(data.pcm), c=>c.charCodeAt(0)).buffer);
      const buffer = context.createBuffer(1,samples.length,16000);
      const out = buffer.getChannelData(0);
      samples.forEach((v,i)=>{out[i]=v/32768;});
      const key=data.type+data.speaker;
      const when = Math.max(context.currentTime,cursor.get(key) ?? 0);
      if (when > context.currentTime+0.3) return;
      const node = context.createBufferSource();
      node.buffer = buffer;
      node.connect(context.destination);
      if (lead && data.type==='roomAudio') node.connect(mix);
      node.start(when);
      cursor.set(key,when+buffer.duration);
    }
  };
  const stop = () => {
    if (closed) return;
    closed=true;
    clearTimeout(timeout);
    channel.removeEventListener('message',listen);
    channel.removeEventListener('close',lost);
    document.removeEventListener('visibilitychange',visibility);
    window.removeEventListener('pagehide',lost);
    mic?.getTracks().forEach(track=>track.stop());
    mix.stream.getTracks().forEach(track=>track.stop());
    processors.forEach(node=>node.disconnect());
    void context.close();
    send('roomLeave');
  };
  window.addEventListener('pagehide',lost);
  document.addEventListener('visibilitychange',visibility);
  channel.addEventListener('close',lost);
  channel.addEventListener('message',listen);
  void (async()=>{
    // A browser may defer resume indefinitely without a trusted gesture.
    // Keep the microphone and the join UI bounded even in that case.
    timeout=setTimeout(lost,25000);
    const opening = context.resume();
    void opening.catch(lost);
    mic = await captureVoiceMicrophone({audio:{echoCancellation:true,noiseSuppression:true,channelCount:1}});
    if (closed) { mic.getTracks().forEach(t=>t.stop()); return; }
    await opening;
    if (closed) return;
    mic.getAudioTracks()[0].onended=lost;
    publish(mic,true);
    clearTimeout(timeout);
    timeout=setTimeout(lost,5000);
    send('roomJoin');
  })().catch(lost);
  return {stop, media:{input:mix.stream,receive:(s:MediaStream)=>publish(s,false)},
    ready:()=>send('roomReady'), mute(value:boolean){
      muted=value;
      mic?.getAudioTracks().forEach(t=>{t.enabled=!value;});
    }};
}

type Props = {transport:RemoteDesktopInputTransport|null; employeeId:string; sessionId:string; runtimeDeviceId?:string|null};
export function VoiceRoomControl({transport,employeeId,sessionId,runtimeDeviceId}:Props) {
  const active=useRef<ReturnType<typeof connectRoom>|null>(null);
  const [open,show]=useState(false);
  const [muted,mute]=useState(false);
  const [state,status]=useState('');
  const [error,warn]=useState('');
  const voice=useOAuthRealtimeVoice({
    employeeId,sessionId,runtimeDeviceId,
    resolveProviderSettings:async()=> (await agentSettingsAction('overview',employeeId,undefined,runtimeDeviceId??undefined)).agent.providerSettings,
    roomMedia:()=>active.current!.media,
  });
  const wasLive=useRef(false);
  const leave=(reason='')=>{
    wasLive.current=false;
    active.current?.stop();
    active.current=null;
    voice.cancelRecording();
    status('');
    mute(false);
    show(Boolean(reason));
    warn(reason);
  };
  useEffect(()=>()=>leave(),[transport]);
  useEffect(()=>{
    if (!active.current) return;
    if (voice.recordingState==='recording') {
      wasLive.current=true;
      active.current.ready();
    } else if (voice.recordingState==='error' || (wasLive.current && voice.recordingState==='idle')) {
      leave(voice.error || 'Voice disconnected.');
    }
  },[voice.recordingState,voice.error]);
  if (!transport || !('addEventListener' in transport)) return null;
  const join=()=>{
    if (active.current) return;
    warn('');
    status('Joining…');
    const lost=()=>leave('Could not stay connected. Check your microphone and room capacity.');
    try {
      const room=connectRoom(transport as RTCDataChannel,()=>{
        void voice.startRecording().catch(e=>{
          if (active.current===room) leave(e instanceof Error ? e.message : 'Unable to start Voice.');
        });
      },status,lost);
      active.current=room;
    } catch { lost(); }
  };
  const halt=(e:{stopPropagation():void})=>e.stopPropagation();
  const button='rounded-full bg-white/15 px-3 py-2 hover:bg-white/25';
  return <div className="pointer-events-auto absolute left-3 top-12 z-[85] max-h-[60%] max-w-[min(22rem,90%)] overflow-auto rounded-2xl bg-slate-950/95 p-1 text-xs text-white shadow-lg"
    onPointerDown={halt} onPointerUp={halt} onPointerMove={halt} onKeyDown={halt} onKeyUp={halt}
    onMouseDown={halt} onMouseMove={halt} onMouseUp={halt} onClick={halt} onWheel={halt}
    onTouchStart={halt} onTouchMove={halt} onTouchEnd={halt}>
    {!open ? <button type="button" className={button} onClick={()=>show(true)}>Team Voice</button> :
      <div className="space-y-2 p-2">
        <strong>Team Voice · {state || 'Shared chat'}</strong>
        {error && <p role="alert">{error}</p>}
        {!state && <p>Everyone in this call and the chat agent will hear you. Voice can inspect the desktop and act in this chat. Use headphones to prevent echo.</p>}
        <div className="flex gap-2">
          {!state ? <button type="button" className={button} onClick={join}>Join with mic</button> :
            <button type="button" className={button} disabled={state==='Joining…'} onClick={()=>{
              active.current?.mute(!muted); mute(!muted);
            }}>{muted?'Unmute':'Mute'}</button>}
          <button type="button" className={button} onClick={()=>leave()}>{state?'Leave':'Cancel'}</button>
        </div>
      </div>}
  </div>;
}
