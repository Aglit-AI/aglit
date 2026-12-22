import {VoiceRoom, type VoiceEvent} from './voiceRoom';
export type StreamPoint = { x: number; y: number };
export type StreamViewer = { id: string; email: string | null; point: StreamPoint | null };
export type StreamStroke = { id: string; viewerId: string; points: StreamPoint[] };
export type StreamCollaborationState = {
  type: 'streamCollaboration'; selfId: string; ownerId: string | null;
  distinctViewerCount?: number; roomVoice?: boolean;
  viewers: StreamViewer[]; strokes: StreamStroke[];
};
/** Sent by older hosts to the viewer that lost control. Viewers keep watching when they get it. */
export type StreamControlRevoked = {
  type: 'inputControlRevoked'; protocolVersion: 2; viewerSessionId: string; takenByEmail?: string; sentAt: number;
};
type Member = StreamViewer & { send(value: StreamCollaborationState | VoiceEvent | StreamControlRevoked): void; seenAt: number; away?: boolean };
const point = (value: unknown): value is StreamPoint => Boolean(value && typeof value === 'object' &&
  ['x', 'y'].every(key => { const n = (value as Record<string, unknown>)[key];
    return typeof n === 'number' && Number.isFinite(n) && n >= 0 && n <= 1; }));

/** One host-owned room per capture target. Identity comes from admitted signaling. */
export class StreamCollaborationRoom {
  private voice = new VoiceRoom();
  private members = new Map<string, Member>();
  // Count receive-only peers locally. Only participants share their identities with the room.
  private watchers = new Map<string, string | null>();
  private ownerId: string | null = null;
  private strokes: StreamStroke[] = [];
  watch(id: string, email: string | undefined) {
    this.watchers.set(id, email?.trim().toLowerCase() || null);
    this.broadcast();
  }
  join(id: string, email: string | undefined, send: Member['send']) {
    this.members.set(id, { id, email: email?.trim().toLowerCase() || null, point: null, send, seenAt: Date.now() });
    this.ownerId ??= id;
    this.handOffFromAwayOwner();
    this.broadcast();
  }
  /**
   * A dropped connection stays in the room while it may still recover. Until then it must not
   * keep control from the same person's new connection, which would ignore all their input.
   */
  setAway(id: string, away: boolean) {
    const member = this.members.get(id);
    if (!member || Boolean(member.away) === away) return;
    member.away = away;
    if (this.handOffFromAwayOwner()) this.broadcast();
  }
  /** Same account only: another account still has to take control explicitly. */
  private handOffFromAwayOwner(): boolean {
    const owner = this.ownerId ? this.members.get(this.ownerId) : undefined;
    if (!owner?.away || !owner.email) return false;
    const next = [...this.members.values()].reverse()
      .find(member => !member.away && member.email === owner.email);
    if (!next) return false;
    this.ownerId = next.id;
    return true;
  }
  leave(id: string) {
    this.voice.leave(id);
    if (!this.watchers.delete(id) && !this.members.delete(id)) return;
    this.strokes = this.strokes.filter(stroke => stroke.viewerId !== id);
    if (this.ownerId === id) this.ownerId = this.members.keys().next().value ?? null;
    this.broadcast();
  }
  sharesVoiceScreen(id: string, scope: string, callId: string) {
    return this.members.has(id) && this.voice.sharesScreen(id, scope, callId);
  }
  hasControl(id: string) { return this.members.has(id) && this.ownerId === id; }
  get empty() { return this.members.size === 0 && this.watchers.size === 0; }
  expireCursors(now = Date.now()) {
    let changed = false;
    for (const member of this.members.values()) {
      if (member.point && now - member.seenAt >= 5000) { member.point = null; changed = true; }
    }
    if (changed) this.broadcast();
  }
  receive(id: string, packet: Record<string, unknown>, chatScope?: string): boolean {
    const member = this.members.get(id);
    if (!member) return true;
    if (typeof packet.type === 'string' && packet.type.startsWith('room')) {
      if (chatScope) this.voice.receive(id, chatScope, packet, event => {
        try { member.send(event); } catch { /* Closing peer */ }
      });
      return true;
    }
    if (!['streamPresence', 'streamAnnotate', 'streamClear', 'takeControl'].includes(String(packet.type))) return false;
    member.seenAt = Date.now();
    if (packet.type === 'takeControl') {
      // Control moves; every other viewer keeps watching the stream and sees the new holder.
      this.ownerId = id;
    }
    if (packet.type === 'streamClear') this.strokes = this.strokes.filter(stroke => stroke.viewerId !== id);
    if (packet.type === 'streamPresence') {
      if (packet.point !== null && !point(packet.point)) return true;
      member.point = packet.point as StreamPoint | null;
    }
    if (packet.type === 'streamAnnotate') {
      if (typeof packet.strokeId !== 'string' || packet.strokeId.length > 100 || !point(packet.point)) return true;
      const key = id + ':' + packet.strokeId;
      let stroke = this.strokes.find(entry => entry.id === key);
      if (!stroke) {
        stroke = { id: key, viewerId: id, points: [] };
        this.strokes = [...this.strokes.slice(-19), stroke];
      }
      if (stroke.points.length < 250) stroke.points.push(packet.point);
    }
    this.broadcast();
    return true;
  }
  private broadcast() {
    const viewers = [...this.members.values()].map(({ id, email, point, seenAt }) =>
      ({ id, email, point: Date.now() - seenAt < 5000 ? point : null }));
    const identities = new Set(viewers.map(viewer => viewer.email ?? viewer.id));
    for (const [id, email] of this.watchers) identities.add(email ?? id);
    for (const member of this.members.values()) {
      try { member.send({ type: 'streamCollaboration', roomVoice: true, selfId: member.id, ownerId: this.ownerId,
        distinctViewerCount: identities.size, viewers, strokes: this.strokes }); }
      catch { /* A closing peer must not interrupt the other viewers. */ }
    }
  }
}
