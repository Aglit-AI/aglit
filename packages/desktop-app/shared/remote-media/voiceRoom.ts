export type VoiceEvent =
  | { type: 'roomAudio' | 'roomAgent'; speaker: string; pcm: string }
  | { type: 'roomState'; count: number; lead: boolean; ready: boolean };

type Peer = { scope: string; send(event: VoiceEvent): void };

// One existing chat Voice call per group. Only the first member publishes
// assistant audio. The host binds each sender to its admitted chat and target.
export class VoiceRoom {
  private peers = new Map<string, Peer>();
  private connected = new Map<string, string>();

  sharesScreen(id: string, scope: string, callId: string) {
    return this.connected.get(id) === callId && this.group(scope)[0]?.[0] === id;
  }

  private group(scope: string) {
    return [...this.peers].filter(([, peer]) => peer.scope === scope);
  }
  private update(scope: string) {
    const group = this.group(scope);
    const ready = this.connected.has(group[0]?.[0]);
    group.forEach(([, peer], i) =>
      peer.send({ type:'roomState', count:group.length, lead:i===0, ready }));
  }
  leave(id: string) {
    const peer = this.peers.get(id);
    if (!peer) return;
    this.peers.delete(id);
    this.connected.delete(id);
    this.update(peer.scope);
  }
  receive(id:string, scope:string, packet:Record<string, unknown>, send:Peer['send']) {
    if (packet.type === 'roomLeave') return this.leave(id);
    const group = this.group(scope);
    if (packet.type === 'roomJoin') {
      if (!this.peers.has(id) && group.length < 8) this.peers.set(id, {scope,send});
      this.update(scope);
      return;
    }
    if (this.peers.get(id)?.scope !== scope) return;
    const lead = group[0]?.[0] === id;
    if (packet.type === 'roomReconnecting' && lead) {
      // An obsolete peer cannot clear the replacement call's readiness.
      if (this.connected.has(id) && this.connected.get(id) === packet.callId) {
        this.connected.delete(id);
        this.update(scope);
      }
      return;
    }
    if (packet.type === 'roomReady' && lead) {
      this.connected.set(id, typeof packet.callId === 'string' && /^[a-zA-Z0-9-]{1,80}$/.test(packet.callId)
        ? packet.callId : '');
      this.update(scope);
      return;
    }
    const {type,pcm} = packet;
    if (type !== 'roomAudio' && !(type === 'roomAgent' && lead)) return;
    if (typeof pcm !== 'string' || pcm.length !== 2732 || !/^[A-Za-z0-9+/]{2731}=$/.test(pcm)) return;
    for (const [other,peer] of group)
      if (other !== id) peer.send({type,speaker:id,pcm});
  }
}
