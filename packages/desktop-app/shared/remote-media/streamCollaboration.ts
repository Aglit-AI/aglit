export type StreamPoint = { x: number; y: number };
export type StreamViewer = { id: string; email: string | null; point: StreamPoint | null };
export type StreamStroke = { id: string; viewerId: string; points: StreamPoint[] };
export type StreamCollaborationState = {
  type: 'streamCollaboration'; selfId: string; ownerId: string | null;
  viewers: StreamViewer[]; strokes: StreamStroke[];
};
/** Sent to the viewer that held control when another viewer takes it; that viewer disconnects. */
export type StreamControlRevoked = {
  type: 'inputControlRevoked'; protocolVersion: 2; viewerSessionId: string; takenByEmail?: string; sentAt: number;
};
type Member = StreamViewer & { send(value: StreamCollaborationState | StreamControlRevoked): void; seenAt: number };
const point = (value: unknown): value is StreamPoint => Boolean(value && typeof value === 'object' &&
  ['x', 'y'].every(key => { const n = (value as Record<string, unknown>)[key];
    return typeof n === 'number' && Number.isFinite(n) && n >= 0 && n <= 1; }));

/** One host-owned room per capture target. Identity comes from admitted signaling. */
export class StreamCollaborationRoom {
  private members = new Map<string, Member>();
  private ownerId: string | null = null;
  private strokes: StreamStroke[] = [];
  join(id: string, email: string | undefined, send: Member['send']) {
    this.members.set(id, { id, email: email?.trim().toLowerCase() || null, point: null, send, seenAt: Date.now() });
    this.ownerId ??= id;
    this.broadcast();
  }
  leave(id: string) {
    this.members.delete(id);
    this.strokes = this.strokes.filter(stroke => stroke.viewerId !== id);
    if (this.ownerId === id) this.ownerId = this.members.keys().next().value ?? null;
    this.broadcast();
  }
  hasControl(id: string) { return this.members.has(id) && this.ownerId === id; }
  get empty() { return this.members.size === 0; }
  expireCursors(now = Date.now()) {
    let changed = false;
    for (const member of this.members.values()) {
      if (member.point && now - member.seenAt >= 5000) { member.point = null; changed = true; }
    }
    if (changed) this.broadcast();
  }
  receive(id: string, packet: Record<string, unknown>): boolean {
    const member = this.members.get(id);
    if (!member) return true;
    if (!['streamPresence', 'streamAnnotate', 'streamClear', 'takeControl'].includes(String(packet.type))) return false;
    member.seenAt = Date.now();
    if (packet.type === 'takeControl') {
      const previous = this.ownerId;
      this.ownerId = id;
      // Take control boots the previous holder instead of leaving it watching with a stale banner.
      if (previous && previous !== id) this.boot(previous, member.email);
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
  private boot(id: string, takenByEmail: string | null) {
    const booted = this.members.get(id);
    if (!booted) return;
    this.members.delete(id);
    this.strokes = this.strokes.filter(stroke => stroke.viewerId !== id);
    try {
      booted.send({ type: 'inputControlRevoked', protocolVersion: 2, viewerSessionId: id, sentAt: Date.now(),
        ...(takenByEmail ? { takenByEmail } : {}) });
    } catch { /* Its peer is closing anyway. */ }
  }
  private broadcast() {
    const viewers = [...this.members.values()].map(({ id, email, point, seenAt }) =>
      ({ id, email, point: Date.now() - seenAt < 5000 ? point : null }));
    for (const member of this.members.values()) {
      try { member.send({ type: 'streamCollaboration', selfId: member.id, ownerId: this.ownerId, viewers, strokes: this.strokes }); }
      catch { /* A closing peer must not interrupt the other viewers. */ }
    }
  }
}
