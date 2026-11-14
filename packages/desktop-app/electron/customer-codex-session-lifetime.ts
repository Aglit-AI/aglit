import {acquireCustomerCodexSession, type CustomerCodexSession} from './customer-codex-session';

type Dependencies = Parameters<typeof acquireCustomerCodexSession>[0];
type Entry = {binding: string; session: Promise<CustomerCodexSession>};
const owners = new WeakMap<AbortSignal, Map<string, Entry>>();

/** Retain the existing locked refresh owner only for this admitted account lifetime. */
export async function acquireRetainedCustomerCodexSession(deps: Dependencies, signal: AbortSignal): Promise<CustomerCodexSession> {
  signal.throwIfAborted();
  let accounts = owners.get(signal);
  if (!accounts) { accounts = new Map(); owners.set(signal, accounts); }
  let entry = accounts.get(deps.home);
  if (entry && entry.binding !== deps.binding) throw Error('Original Codex account binding changed');
  if (!entry) {
    const originalAccounts = accounts;
    const pending = acquireCustomerCodexSession(deps).then(async session => {
      if (signal.aborted) { await session.close(); signal.throwIfAborted(); }
      signal.addEventListener('abort', () => {
        originalAccounts.delete(deps.home);
        void session.close().catch(() => undefined);
      }, {once: true});
      return session;
    });
    entry = {binding: deps.binding, session: pending};
    accounts.set(deps.home, entry);
    const originalEntry = entry;
    void pending.catch(() => {
      if (originalAccounts.get(deps.home) === originalEntry) originalAccounts.delete(deps.home);
    });
  }
  const session = await entry.session;
  signal.throwIfAborted();
  return session;
}
