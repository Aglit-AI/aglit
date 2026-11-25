import { randomUUID } from 'node:crypto';
type CaptureTarget = {sessionId?: string; chatSessionId?: string; employeeId?: string; streamId?: string;
  streamType?: string; displayId?: number | null; captureSpeakerAudio?: boolean; audioCaptureId?: string};
type AudioService = {
  startWebRtcSystemAudio(input: {sessionKey: string; displayId: number}): Promise<void>;
  readWebRtcSystemAudio(input: {sessionKey: string; maxFrames: number; timeoutMs: number}): Promise<unknown>;
  stopWebRtcSystemAudio(sessionKey: string): Promise<void>;
};
/** Existing IPC transport only. Authorization is re-evaluated by the owning handler on every pull. */
export function createNativeWebRtcAudioTransport() {
  const captures = new Map<string, {sender: any; frame: any; scope: string; sessionKey: string;
    readPending: boolean; timer: ReturnType<typeof setTimeout>; close: () => Promise<void>}>();
  const scope = (p: CaptureTarget) => JSON.stringify([p.sessionId,p.chatSessionId,p.employeeId,p.streamId,
    p.streamType ?? 'desktop',p.displayId,p.captureSpeakerAudio === true]);
  return async (operation: string, payload: CaptureTarget, event: any, service: AudioService,
    assertAuthorized: () => void) => {
    if (operation === 'audio-start') {
      assertAuthorized();
      if ((payload.streamType ?? 'desktop') !== 'desktop' || payload.captureSpeakerAudio !== true)
        throw Error('Screen Control speaker audio requires an admitted display audio target');
      if (captures.size >= 1) throw Error('Screen Control speaker audio is already in use');
      const id = randomUUID(), sessionKey = 'webrtc-audio:' + id;
      let closed: Promise<void> | undefined;
      const entry = {sender:event.sender, frame:event.senderFrame, scope:scope(payload), sessionKey,
        readPending:false, timer:undefined as unknown as ReturnType<typeof setTimeout>,
        close: () => {
          if (!closed) {
            captures.delete(id);
            clearTimeout(entry.timer);
            event.sender.removeListener('destroyed', onDestroyed);
            event.sender.removeListener('render-process-gone', onDestroyed);
            closed = service.stopWebRtcSystemAudio(sessionKey).catch(() => {});
          }
          return closed;
        }};
      const onDestroyed = () => {void entry.close();};
      captures.set(id, entry);
      event.sender.once('destroyed', onDestroyed);
      event.sender.once('render-process-gone', onDestroyed);
      try {
        await service.startWebRtcSystemAudio({sessionKey,displayId:payload.displayId!});
        assertAuthorized();
        if (captures.get(id) !== entry) {
          await service.stopWebRtcSystemAudio(sessionKey);
          throw Error('Screen Control audio owner closed');
        }
        entry.timer = setTimeout(onDestroyed, 15000);
        entry.timer.unref?.();
        return {success:true, audioCaptureId:id};
      } catch (error) {
        // The viewer only sees a generic notice; keep the real cause in the app log.
        console.error("[ScreenControlAudio] Speaker capture did not start:", error instanceof Error ? error.message : String(error));
        await entry.close(); throw error;
      }
    }
    const entry = payload.audioCaptureId ? captures.get(payload.audioCaptureId) : undefined;
    if (!entry || entry.sender !== event.sender || entry.frame !== event.senderFrame || entry.scope !== scope(payload))
      throw Error('Exact Screen Control audio lease required');
    // Cleanup remains possible after signaling revocation, solely for this owner.
    if (operation === 'audio-stop') {await entry.close(); return {success:true};}
    if (operation !== 'audio-read') throw Error('Unknown Screen Control audio operation');
    try {
      assertAuthorized();
      if (entry.readPending) throw Error('One Screen Control audio read is allowed');
      entry.readPending = true;
      clearTimeout(entry.timer);
      entry.timer = setTimeout(() => {void entry.close();}, 15000);
      entry.timer.unref?.();
      const audio = await service.readWebRtcSystemAudio({sessionKey:entry.sessionKey,maxFrames:4800,timeoutMs:1000});
      assertAuthorized();
      if (captures.get(payload.audioCaptureId!) !== entry) throw Error('Screen Control audio owner closed');
      return {success:true, audio};
    } catch (error) {await entry.close(); throw error;}
    finally {entry.readPending = false;}
  };
}
