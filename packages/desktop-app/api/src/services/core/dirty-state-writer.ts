/** Serialize full snapshots and collapse concurrent changes before taking the next snapshot.
 * Callers only succeed once their requested revision has been persisted.
 * Failed writes remain dirty and can be retried by a later caller.
 */
export class DirtyStateWriter {
  private revision = 0;
  private committedRevision = 0;
  private running: Promise<void> | null = null;

  constructor(private readonly write: () => Promise<void>) {}

  markDirty(): void {
    this.revision += 1;
  }

  async flush(): Promise<void> {
    const requestedRevision = this.revision;
    while (this.committedRevision < requestedRevision) {
      if (!this.running) {
        // Defer snapshot construction too: concurrent callers must not each allocate
        // and serialize a large snapshot before they join the shared write.
        this.running = Promise.resolve().then(async () => {
          try {
            const revision = this.revision;
            await this.write();
            this.committedRevision = revision;
          } finally {
            this.running = null;
          }
        });
      }
      await this.running;
      // Wait only for this caller's revision. Continuous later activity must not
      // indefinitely postpone a token rotation that is already durable.
    }
  }
}
