import type { MobileVoiceOutboxStorage, MobileVoiceTurn } from './mobileVoiceOutbox';
type Store = {
  getItemAsync(key: string): Promise<string | null>;
  setItemAsync(key: string, value: string): Promise<void>;
  deleteItemAsync(key: string): Promise<void>;
};
type Entry = { id: string; parts: number };
/** Speech stays in native secure storage. Commit the index only after every payload chunk is saved. */
export function createSecureMobileVoiceOutboxStorage(
  store: Store,
  hash: (value: string) => Promise<string>
): MobileVoiceOutboxStorage {
  let writes: Promise<unknown> = Promise.resolve();
  const serial = <T>(run: () => Promise<T>): Promise<T> => {
    const next = writes.catch(() => {}).then(run);
    writes = next;
    return next;
  };
  const prefix = async (accountId: string) => 'aglit_voice_outbox_' + (await hash(accountId));
  const entries = async (base: string): Promise<Entry[]> => {
    const raw = await store.getItemAsync(base + '_index');
    if (!raw) return [];
    const parsed: unknown = JSON.parse(raw);
    if (
      !Array.isArray(parsed) ||
      parsed.some(
        item =>
          !item || typeof item.id !== 'string' || !Number.isInteger(item.parts) || item.parts < 1
      )
    )
      throw new Error('Saved Voice requests could not be read.');
    return parsed;
  };
  const turnBase = async (base: string, id: string) => base + '_' + (await hash(id));
  return {
    save: turn =>
      serial(async () => {
        const base = await prefix(turn.accountId);
        const index = await entries(base);
        if (index.some(item => item.id === turn.clientMessageId))
          throw new Error('Voice request already saved.');
        const key = await turnBase(base, turn.clientMessageId);
        const json = JSON.stringify(turn);
        // At most 1,400 UTF-8 bytes per chunk, including non-Latin speech.
        const chunks = json.match(/[\s\S]{1,350}/g) ?? [];
        for (let n = 0; n < chunks.length; n++) await store.setItemAsync(key + '_' + n, chunks[n]);
        await store.setItemAsync(
          base + '_index',
          JSON.stringify([...index, { id: turn.clientMessageId, parts: chunks.length }])
        );
      }),
    list: accountId =>
      serial(async () => {
        const base = await prefix(accountId);
        const result: MobileVoiceTurn[] = [];
        for (const entry of await entries(base)) {
          const key = await turnBase(base, entry.id);
          let json = '';
          for (let n = 0; n < entry.parts; n++) {
            const chunk = await store.getItemAsync(key + '_' + n);
            if (chunk === null) throw new Error('A saved Voice request is incomplete.');
            json += chunk;
          }
          const turn = JSON.parse(json) as MobileVoiceTurn;
          if (
            turn.accountId !== accountId ||
            turn.clientMessageId !== entry.id ||
            typeof turn.text !== 'string' ||
            !turn.scope?.sessionId
          )
            throw new Error('Saved Voice request ownership is invalid.');
          // Discard obsolete routing fields while retaining accepted speech and its receipt identity.
          result.push({
            ...turn,
            scope: { deviceId: turn.scope.deviceId, employeeId: turn.scope.employeeId, sessionId: turn.scope.sessionId },
          });
        }
        return result;
      }),
    remove: (accountId, id) =>
      serial(async () => {
        const base = await prefix(accountId);
        const index = await entries(base);
        const entry = index.find(item => item.id === id);
        if (!entry) return;
        // The server receipt is committed before regenerable payload cleanup.
        await store.setItemAsync(
          base + '_index',
          JSON.stringify(index.filter(item => item.id !== id))
        );
        const key = await turnBase(base, id);
        for (let n = 0; n < entry.parts; n++)
          await store.deleteItemAsync(key + '_' + n).catch(() => {});
      }),
  };
}
