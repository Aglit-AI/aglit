/**
 * Copies of another computer's provider accounts are held on a 10 minute lease. An idle
 * computer does not renew them: the lease is renewed when a model is about to be listed or
 * used, so a computer nobody is using sends nothing. A change (grant, revoke, pool edit, a
 * computer joining) still syncs at once through the account notice stream.
 */
const LEASE_MS = 10 * 60_000;
const RENEW_AFTER_MS = 5 * 60_000;
const RETRY_AFTER_MS = 30_000;
const WAIT_MS = 12_000;
let run: (() => Promise<void>) | undefined;
let syncedAt = 0;
let triedAt = 0;
let inflight: Promise<void> | undefined;

/** The running account sync offers its provider sync; undefined when it stops. */
export function serveProviderSyncDemand(next: (() => Promise<void>) | undefined) {
  run = next;
  syncedAt = 0;
  triedAt = 0;
}
/** Every provider sync, whatever started it, reports here. */
export function noteProviderSync(succeeded: boolean) {
  triedAt = Date.now();
  if (succeeded) syncedAt = triedAt;
}
/**
 * Called before leased accounts are listed or used. Fresh leases cost nothing. Leases past
 * half their life renew in the background; leases at their end are awaited briefly, so the
 * first request after an idle stretch still finds its account.
 */
export async function demandProviderSync(): Promise<void> {
  if (!run) return;
  const age = Date.now() - syncedAt;
  if (age < RENEW_AFTER_MS) return;
  if (!inflight && Date.now() - triedAt >= RETRY_AFTER_MS) {
    const started = run().then(() => undefined, () => undefined).finally(() => { if (inflight === started) inflight = undefined; });
    inflight = started;
  }
  if (!inflight || age < LEASE_MS - 30_000) return;
  let timer: ReturnType<typeof setTimeout> | undefined;
  await Promise.race([inflight, new Promise<void>(resolve => { timer = setTimeout(resolve, WAIT_MS); timer.unref(); })]);
  clearTimeout(timer);
}
