/** Migration compatibility only: retain existing cloud storage without deleting it.
 * The music feature has no routes or bindings. Old alarms settle without SQL or
 * rescheduling; remove this class only with an explicitly approved data deletion.
 */
export class MusicJobState {
  async alarm(): Promise<void> {}
}
