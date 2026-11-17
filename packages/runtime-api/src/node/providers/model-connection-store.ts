/** One bounded owner row. All mutations run inside the existing SQLite worker. */
export type RegisteredModelEndpoint = { id: string; name: string; device_id: string; identity_fingerprint: string };
export type PublishedModel = { connection_id: string; model_id: string };
export type ModelAccountPool = { id: string; name: string; connection_ids: string[] };
export type ModelConnectionState = { proxying_enabled: boolean; revision: number; serving_enabled: boolean; preferred_connection_id: string | null; endpoints: RegisteredModelEndpoint[]; published_models: PublishedModel[]; pools: ModelAccountPool[]; pool_account_id?: string };
export const emptyModelConnectionState = (): ModelConnectionState => ({ revision: 0, proxying_enabled: false, serving_enabled: false, preferred_connection_id: null, endpoints: [], published_models: [], pools: [] });
const taskRunPart = '[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}';
const modelPoolSessionId = new RegExp('^(?:[a-f0-9-]{36}|task-' + taskRunPart + '-' + taskRunPart + ')$');

export function modelConnectionStore(database: any, action: string, payload: any, runTransaction: (fn: () => ModelConnectionState) => () => ModelConnectionState): ModelConnectionState {
  if (!payload || typeof payload.ownerId !== 'string' || !payload.ownerId || payload.ownerId.length > 256) throw Error('Model connection owner required');
  database.exec('CREATE TABLE IF NOT EXISTS model_connection_settings (owner_id TEXT PRIMARY KEY, revision INTEGER NOT NULL, value TEXT NOT NULL)');
  const read = () => {
    const row = database.prepare('SELECT value FROM model_connection_settings WHERE owner_id=?').get(payload.ownerId);
    const state = row ? JSON.parse(row.value) as ModelConnectionState : emptyModelConnectionState();
    state.published_models ??= []; // An old device-wide flag never publishes accounts.
    state.pools ??= [];
    state.proxying_enabled ??= Boolean(state.preferred_connection_id || state.endpoints.length || state.serving_enabled);
    state.serving_enabled = state.published_models.length > 0;
    return state;
  };
  if (action === 'pin-pool-account') {
    const { ownerId, poolId, sessionId, accountId } = payload;
    if (typeof sessionId !== 'string' || !modelPoolSessionId.test(sessionId)) throw Error('Invalid pool session');
    database.exec('CREATE TABLE IF NOT EXISTS model_pool_sessions (owner_id TEXT, pool_id TEXT, session_id TEXT, account_id TEXT NOT NULL, PRIMARY KEY (owner_id, pool_id, session_id))');
    return runTransaction(() => {
      const state = read();
      if (accountId && state.pools.some(pool => pool.id === poolId && pool.connection_ids.includes(accountId))) {
        database.prepare('INSERT OR IGNORE INTO model_pool_sessions VALUES (?, ?, ?, ?)').run(ownerId, poolId, sessionId, accountId);
      }
      const pin = database.prepare('SELECT account_id FROM model_pool_sessions WHERE owner_id=? AND pool_id=? AND session_id=?')
        .get(ownerId, poolId, sessionId);
      return { ...state, pool_account_id: pin?.account_id };
    })();
  }
  if (action === 'read') return read();
  return runTransaction(() => {
    const state = read();
    const before = JSON.stringify(state);
    if (!Number.isSafeInteger(payload.expected_revision) || payload.expected_revision !== state.revision)
      throw Object.assign(Error('Model connections changed; refresh before retrying'), { code: 'MODEL_CONNECTION_CONFLICT' });
    if (action === 'set-proxying') {
      if (typeof payload.enabled !== 'boolean') throw Error('Invalid model proxy setting');
      state.proxying_enabled = payload.enabled;
    } else if (action === 'save-pool') {
      const pool = payload.pool as ModelAccountPool;
      if (!pool || Object.keys(pool).sort().join(',') !== 'connection_ids,id,name' ||
          !/^local:pool:[A-Za-z0-9._-]{1,80}$/.test(pool.id) || typeof pool.name !== 'string' ||
          !pool.name.trim() || pool.name.length > 100 || /[\x00-\x1f\x7f]/.test(pool.name) ||
          !Array.isArray(pool.connection_ids) || !pool.connection_ids.length || pool.connection_ids.length > 32 ||
          new Set(pool.connection_ids).size !== pool.connection_ids.length || pool.connection_ids.some(id =>
            typeof id !== 'string' || !/^local:[A-Za-z0-9._:-]{1,180}$/.test(id) || id.startsWith('local:pool:'))) throw Error('Invalid model account pool');
      if (!state.pools.some(value => value.id === pool.id) && state.pools.length >= 32) throw Error('Model account pool limit reached');
      state.pools = [...state.pools.filter(value => value.id !== pool.id), pool];
    } else if (action === 'register') {
      const entry = payload.endpoint as RegisteredModelEndpoint;
      if (!entry || !/^remote:[A-Za-z0-9._:-]{1,180}$/.test(entry.id) || entry.id !== 'remote:' + entry.device_id ||
          typeof entry.name !== 'string' || !entry.name.trim() || entry.name.length > 100 || /[\x00-\x1f\x7f]/.test(entry.name) ||
          !/^[a-f0-9]{64}$/.test(entry.identity_fingerprint)) throw Error('Invalid model endpoint');
      const prior = state.endpoints.find(value => value.id === entry.id);
      if (prior && prior.identity_fingerprint !== entry.identity_fingerprint) throw Error('Remove the existing endpoint before changing its identity');
      if (!prior && state.endpoints.length >= 32) throw Error('Model endpoint limit reached');
      state.endpoints = [...state.endpoints.filter(value => value.id !== entry.id), entry];
    } else if (action === 'remove') {
      state.endpoints = state.endpoints.filter(value => value.id !== payload.connection_id);
      state.pools = state.pools.filter(value => value.id !== payload.connection_id);
      state.published_models = state.published_models.filter(value => value.connection_id !== payload.connection_id);
      if (state.preferred_connection_id === payload.connection_id) state.preferred_connection_id = null;
    } else if (action === 'prefer') {
      if (payload.connection_id !== null && (typeof payload.connection_id !== 'string' || !/^[A-Za-z0-9._:-]{1,200}$/.test(payload.connection_id))) throw Error('Invalid model preference');
      state.preferred_connection_id = payload.connection_id;
    } else if (action === 'publish') {
      if (typeof payload.connection_id !== 'string' || !/^local:[A-Za-z0-9._:-]{1,180}$/.test(payload.connection_id) ||
          typeof payload.model_id !== 'string' || !/^[A-Za-z0-9][A-Za-z0-9._:/-]{0,255}$/.test(payload.model_id) || typeof payload.published !== 'boolean') throw Error('Invalid model publication');
      if (payload.published && state.published_models.some(value => value.model_id === payload.model_id && value.connection_id !== payload.connection_id))
        throw Error('This model already has a published source; unpublish it before selecting another');
      state.published_models = state.published_models.filter(value => !(value.connection_id === payload.connection_id && value.model_id === payload.model_id));
      if (payload.published) {
        state.proxying_enabled = true;
        if (state.published_models.length >= 256) throw Error('Published model limit reached');
        state.published_models.push({connection_id:payload.connection_id,model_id:payload.model_id});
      }
    } else if (action === 'unpublish-all') {
      state.published_models = [];
    } else throw Error('Unknown model connection mutation');
    state.serving_enabled = state.published_models.length > 0;
    if (JSON.stringify(state) === before) return state;
    state.revision++;
    database.prepare('INSERT INTO model_connection_settings(owner_id,revision,value) VALUES(?,?,?) ON CONFLICT(owner_id) DO UPDATE SET revision=excluded.revision,value=excluded.value')
      .run(payload.ownerId, state.revision, JSON.stringify(state));
    return state;
  })();
}
