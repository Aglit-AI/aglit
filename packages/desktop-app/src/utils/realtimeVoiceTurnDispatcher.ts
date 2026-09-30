type Source = 'turn' | 'delegation';

/** Endpointed user turns and client delegations describe the same request. */
export class RealtimeVoiceTurnDispatcher {
  private seen = new Set<string>();
  private unmatched: { source: Source; text: string; at: number }[] = [];
  constructor(
    private dispatch: (text: string) => void,
    private now = () => Date.now()
  ) {}

  accept(source: Source, transcript: string, id?: string): void {
    const text = transcript.trim();
    if (!text) return;
    if (id) {
      const key = `${source}:${id}`;
      if (this.seen.has(key)) return;
      this.seen.add(key);
    }
    const at = this.now();
    this.unmatched = this.unmatched.filter(item => at - item.at < 30_000);
    const paired = this.unmatched.findIndex(item => item.source !== source && item.text === text);
    if (paired !== -1) {
      this.unmatched.splice(paired, 1);
      return;
    }
    this.unmatched.push({ source, text, at });
    this.dispatch(text);
  }
}
