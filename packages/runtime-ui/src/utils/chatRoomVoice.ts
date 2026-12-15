import type { ProviderModelSettings, RealtimeVoiceEvent } from '@aglit-ai/types';
import type { VoiceEvent } from '../../../desktop-app/shared/remote-media/voiceRoom';
import { captureVoiceMicrophone } from './browserVoiceMicrophone';
import type { CodexVoiceScope } from './codexVoiceTransport';
import { OAuthRealtimeVoice } from './oauthRealtimeVoice';
import type { findVoiceDesktop } from './voiceDesktop';

type Desktop = NonNullable<ReturnType<typeof findVoiceDesktop>>;

/** One browser microphone per participant. The elected member owns the
 * existing OAuth Voice session and forwards its replies to the other peers. */
export class ChatRoomVoice {
  private room?: ReturnType<typeof connectRoom>;
  private agent?: OAuthRealtimeVoice;
  private stopped = false;

  constructor(
    private desktop: Desktop,
    private emit: (event: RealtimeVoiceEvent) => void,
    private settings: ProviderModelSettings,
    private scope: CodexVoiceScope
  ) {}

  private lost = () => {
    if (!this.stopped) this.emit({ type: 'error', message: 'Voice disconnected. Reopen the shared desktop and try again.' });
  };

  async start(deviceId?: string) {
    if (this.stopped || this.desktop.signal.aborted) throw new Error('Shared desktop disconnected.');
    this.desktop.signal.addEventListener('abort', this.lost, { once: true });
    const lead = async () => {
      if (this.stopped || !this.room || this.agent) return;
      try {
        const agent = this.agent = new OAuthRealtimeVoice(event => {
          if (this.stopped) return;
          if (event.type === 'ready' && this.agent?.callId) this.room?.ready(this.agent.callId);
          this.emit(event);
        }, this.settings, this.scope, this.room.media);
        await agent.start();
      } catch (cause) {
        if (!this.stopped) this.emit({ type: 'error',
          message: cause instanceof Error ? cause.message : 'Unable to start Voice.' });
      }
    };
    this.room = connectRoom(this.desktop.channel, lead, this.emit, this.lost, deviceId);
  }

  speak(text: string) { this.agent?.speak(text); }

  stop() {
    if (this.stopped) return;
    this.stopped = true;
    this.desktop.signal.removeEventListener('abort', this.lost);
    this.agent?.stop();
    this.room?.stop();
  }
}

function connectRoom(channel: RTCDataChannel, leadCall: () => void,
  emit: (event: RealtimeVoiceEvent) => void, fail: () => void, deviceId?: string) {
  const context = new AudioContext({sampleRate:16000});
  const mix = context.createMediaStreamDestination();
  const cursor = new Map<string,number>();
  const processors: ScriptProcessorNode[] = [];
  let mic: MediaStream | undefined;
  let joined = false, lead = false, closed = false, ready = false;
  let timeout: ReturnType<typeof setTimeout> | undefined;
  const lost = () => { if (!closed) fail(); };
  const visibility = () => { if (document.hidden) lost(); };
  const send = (type:string, pcm?:string, callId?:string) => {
    if (channel.readyState !== 'open') return lost();
    if (pcm && channel.bufferedAmount > 32768) return;
    try { channel.send(JSON.stringify({type,pcm,callId})); } catch { lost(); }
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
      if (!joined || closed) return;
      const pcm=Int16Array.from(event.inputBuffer.getChannelData(0),
        x=>Math.round(32767*Math.max(-1,Math.min(x,1))));
      if (human && !lead) {
        let peak = 0;
        for (const sample of pcm) peak = Math.max(peak, Math.abs(sample));
        emit({ type: 'level', value: peak / 32768 });
      }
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
      if (!data.lead && data.ready && !ready) emit({ type: 'ready' });
      ready = data.ready;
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
    mic = await captureVoiceMicrophone({audio: {
      echoCancellation: true, noiseSuppression: true, autoGainControl: true, channelCount: 1,
      ...(deviceId ? { deviceId: { ideal: deviceId } } : {}),
    }});
    if (closed) { mic.getTracks().forEach(t=>t.stop()); return; }
    await opening;
    if (closed) return;
    mic.getAudioTracks()[0].onended=lost;
    publish(mic,true);
    clearTimeout(timeout);
    timeout=setTimeout(lost,5000);
    send('roomJoin');
  })().catch(cause => {
    if (!closed) emit({ type: 'error', message: cause instanceof Error ? cause.message : 'Unable to open microphone.' });
  });
  return {stop, media:{input:mix.stream,receive:(s:MediaStream)=>publish(s,false)},
    ready:(callId:string)=>send('roomReady', undefined, callId)};
}
