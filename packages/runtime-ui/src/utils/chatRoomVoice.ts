import type { ProviderModelSettings, RealtimeVoiceEvent } from '@aglit-ai/types';
import type { VoiceEvent } from '../../../desktop-app/shared/remote-media/voiceRoom';
import { captureVoiceMicrophone } from './browserVoiceMicrophone';
import type { CodexVoiceScope } from './codexVoiceTransport';
import { OAuthRealtimeVoice } from './oauthRealtimeVoice';
import type { findVoiceDesktop } from './voiceDesktop';

export type ChatRoomVoiceEvent = RealtimeVoiceEvent | { type: 'reconnecting' };
type Desktop = NonNullable<ReturnType<typeof findVoiceDesktop>>;

/** One browser microphone per participant. The elected member owns the
 * existing OAuth Voice session and forwards its replies to the other peers. */
export class ChatRoomVoice {
  private room?: ReturnType<typeof connectRoom>;
  private agent?: OAuthRealtimeVoice;
  // Only expose a negotiated call. Before ready, the offer owns timeout
  // recovery and a late close from a discarded attempt must not end its retry.
  private activeCallId: string | null = null;

  get callId() { return this.activeCallId; }

  private stopped = false;
  private retry?: ReturnType<typeof setTimeout>;

  constructor(
    private desktop: Desktop,
    private emit: (event: ChatRoomVoiceEvent) => void,
    private settings: ProviderModelSettings,
    private scope: CodexVoiceScope
  ) {}

  private lost = () => {
    if (!this.stopped) this.emit({ type: 'error', message: 'Voice disconnected. Reopen the shared desktop and try again.' });
  };

  async start(deviceId?: string) {
    if (this.stopped || this.desktop.signal.aborted) throw new Error('Shared desktop disconnected.');
    this.desktop.signal.addEventListener('abort', this.lost, { once: true });
    let retried = false, recoveredTransport = false;
    const lead = async (handoff = false, ownerRetries = 0) => {
      if (this.stopped || !this.room || this.agent || this.retry !== undefined) return;
      const room = this.room;
      let connected = false;
      let attempt: OAuthRealtimeVoice | undefined;
      const failed = (message: string, reason?: 'timeout' | 'transport' | 'not_ready') => {
        if (this.stopped || this.agent !== attempt) return;
        this.agent = undefined;
        const previous = this.activeCallId;
        this.activeCallId = null;
        attempt?.stop();
        // Leaving the room and releasing the native owner travel over
        // separate channels. A promoted viewer can reach the desktop
        // before the departing caller's process finishes closing.
        const waitingForOwner = handoff && !connected && reason === 'not_ready' && ownerRetries < 2;
        const recover = connected && reason === 'transport' && !recoveredTransport && previous;
        if (!this.desktop.signal.aborted && (waitingForOwner || recover || (!connected && reason === 'timeout' && !retried))) {
          if (recover) {
            recoveredTransport = true;
            this.emit({ type: 'reconnecting' });
            room.reconnecting(recover);
          } else if (!waitingForOwner) retried = true;
          if (this.stopped) return;
          this.retry = setTimeout(() => {
            this.retry = undefined;
            void lead(handoff && !connected, ownerRetries + Number(waitingForOwner));
          }, waitingForOwner ? 2000 * (ownerRetries + 1) : 1250);
          return;
        }
        this.emit({ type: 'error', message });
      };
      try {
        attempt = new OAuthRealtimeVoice(event => {
          if (this.stopped || !attempt || this.agent !== attempt) return;
          if (event.type === 'error') {
            failed(event.message, event.reason);
            return;
          }
          if (event.type === 'ready' && attempt.callId) {
            connected = true;
            this.activeCallId = attempt.callId;
            room.ready(attempt.callId);
          }
          this.emit(event);
        }, this.settings, this.scope, room.media);
        this.agent = attempt;
        await attempt.start();
      } catch (cause) {
        const category = (cause as { body?: { category?: string } } | null)?.body?.category;
        const timeout = category === 'timeout';
        failed(timeout ? 'Voice timed out. Tap Voice to reconnect.' :
          cause instanceof Error ? cause.message : 'Unable to start Voice.', timeout ? 'timeout' : category === 'not_ready' ? 'not_ready' : undefined);
      }
    };
    this.room = connectRoom(this.desktop.channel, handoff => {
      if (!handoff) return void lead();
      // Let the previous call release its lease before the first new offer.
      this.retry = setTimeout(() => {
        this.retry = undefined;
        void lead(true);
      }, 1250);
    }, this.emit, this.lost, deviceId);
  }

  speak(text: string) { this.agent?.speak(text); }

  stop() {
    if (this.stopped) return;
    this.stopped = true;
    const previous = this.activeCallId;
    this.activeCallId = null;
    clearTimeout(this.retry);
    this.desktop.signal.removeEventListener('abort', this.lost);
    const released = this.agent?.stopAndWait();
    this.room?.stop(released, previous);
  }
}

// Flush an earlier leave before reusing this same ordered desktop channel.
// A late acknowledgement must never evict a newly joined microphone.
const pendingLeaves = new WeakMap<RTCDataChannel, () => void>();

function connectRoom(channel: RTCDataChannel, leadCall: (handoff: boolean) => void,
  emit: (event: ChatRoomVoiceEvent) => void, fail: () => void, deviceId?: string) {
  pendingLeaves.get(channel)?.();
  const context = new AudioContext({sampleRate:16000});
  const mix = context.createMediaStreamDestination();
  const cursor = new Map<string,number>();
  const processors: ScriptProcessorNode[] = [];
  let mic: MediaStream | undefined;
  let participants = 0;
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
      participants = data.count;
      // An acknowledged join only establishes membership. Wait for the
      // elected caller to finish negotiation, including its one retry.
      // Presence updates must not extend this deadline indefinitely.
      if (!joined || data.ready || data.lead || ready) {
        clearTimeout(timeout);
        if (!data.lead && !data.ready) {
          timeout = setTimeout(() => {
            if (!closed && !ready && !lead) emit({ type: 'error', message: 'Voice timed out. Tap Voice to reconnect.' });
          }, 130_000);
        }
      }
      // The microphone survives a leader change, but the agent does not.
      // This also applies to the member promoted to start the next call.
      if (ready && !data.ready) emit({ type: 'reconnecting' });
      const promoted = joined && !lead && data.lead;
      joined = true;
      if (!data.lead && data.ready && !ready) emit({ type: 'ready' });
      ready = data.ready;
      if (data.lead && !lead) {
        lead=true;
        leadCall(promoted);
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
  const stop = (released?: Promise<unknown>, previous?: string | null) => {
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
    // Stop capture immediately. Only the elected peer needs to defer the
    // membership change while its authenticated native stop is in flight.
    if (!lead || participants < 2 || !released || channel.readyState !== 'open' || document.hidden) {
      send('roomLeave');
      return;
    }
    if (previous) send('roomReconnecting', undefined, previous);
    const leave = () => {
      if (pendingLeaves.get(channel) !== leave) return;
      pendingLeaves.delete(channel);
      clearTimeout(deadline);
      if (channel.readyState === 'open') send('roomLeave');
    };
    const deadline = setTimeout(leave, 6000);
    pendingLeaves.set(channel, leave);
    void released.then(leave, leave);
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
  return {stop, media:{
      // Each attempt owns its tracks. A failed peer stops them during
      // teardown, but the room keeps the original mix for a fresh peer.
      get input() { return mix.stream.clone(); },
      receive:(s:MediaStream)=>publish(s,false)},
    reconnecting:(callId:string)=>send('roomReconnecting', undefined, callId),
    ready:(callId:string)=>send('roomReady', undefined, callId)};
}
