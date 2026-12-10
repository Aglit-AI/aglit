/** Served by an operator-granted pool host; used only when explicitly selected, never as a default or fallback. */
const EXPLICIT_ONLY_CONNECTION_IDS = new Set(['local:aglit-account-pool']);
const explicitOnly = connection => EXPLICIT_ONLY_CONNECTION_IDS.has(connection.source_connection_id ?? connection.id);

/** Connections must come from fresh, authorized discovery; IDs grant no access. */
function selectModelConnection(connections, preferred, model) {
  const eligible = connection => connection.available && connection.models.length > 0 &&
    (!model || connection.models.some(entry => entry.id === model));
  if (preferred) {
    const selected = connections.find(connection => connection.id === preferred);
    if (selected && eligible(selected) && !EXPLICIT_ONLY_CONNECTION_IDS.has(selected.source_connection_id)) return { status: 'selected', connection_id: selected.id };
    if (EXPLICIT_ONLY_CONNECTION_IDS.has(preferred) || (selected && explicitOnly(selected)))
      return { status: 'preferred-unavailable', connection_id: null };
    // A chosen account that is rate limited, expired or offline rotates to another
    // eligible account serving the same model (team pool first) instead of failing the
    // chat. The model, and so the provider, never changes; only the account does.
    const rotated = model ? selectModelConnection(connections.filter(connection => connection.id !== preferred), null, model)
      : { status: 'preferred-unavailable' };
    return rotated.status === 'selected' ? { ...rotated, rotated_from: preferred }
      : { status: 'preferred-unavailable', connection_id: null };
  }
  const available = connections.filter(connection => eligible(connection) && !explicitOnly(connection));
  const isTeamPool = connection => (connection.source_connection_id ?? connection.id).startsWith('local:team-pool:');
  available.sort((a, b) => Number(!isTeamPool(a)) - Number(!isTeamPool(b)) ||
    Number(a.kind !== 'local') - Number(b.kind !== 'local') || a.id.localeCompare(b.id));
  return available.length ? { status: 'selected', connection_id: available[0].id }
    : { status: 'setup-required', connection_id: null };
}
/** Native composition supplies this private loopback connection. Browser auth
 * and public inference endpoints are never provider credentials. */
function resolveNativeModelConnection(env) {
  const token = env.AGLIT_PROXY_DUMMY_TOKEN?.trim();
  const baseUrl = env.AGLIT_LOCAL_MODEL_PROXY_BASE_URL?.trim();
  if (!token || !baseUrl) throw new Error('Selected model connection is unavailable. Reconnect the selected provider.');
  const url = new URL(baseUrl);
  if (url.protocol !== 'http:' || url.hostname !== '127.0.0.1' || !url.port || url.username || url.password || url.search || url.hash)
    throw new Error('Native model connection required');
  return { local: true, token, baseUrl };
}
/** Preserve a resumed thread's provider transport without changing its selected account.
 * Unknown historical aliases require their original implementation, never an OAuth fallback. */
function prepareNativeCodexResumeEnvironment(env, originalProvider) {
  if (originalProvider === undefined || originalProvider === 'openai') return { ...env };
  if (originalProvider !== 'model_connection') throw new Error('Unsupported original native model provider');
  if (typeof env.AGLIT_MODEL_CONNECTION_ID !== 'string' ||
      !/^[A-Za-z0-9._:-]{1,200}$/.test(env.AGLIT_MODEL_CONNECTION_ID))
    throw new Error('Selected model connection required for native resume');
  resolveNativeModelConnection(env);
  const preserved = { ...env };
  delete preserved.AGLIT_NATIVE_CODEX_OAUTH;
  delete preserved.AGLIT_NATIVE_CODEX_MODEL;
  return preserved;
}
/** Collapse copies of the same account, retaining only fresh authorized routes.
 * Legacy/unknown identities remain separate. A group never joins on a label. */
function flattenModelConnections(connections, model) {
  const groups = new Map();
  const accountDevices = new Set(connections.filter(value => value.kind === 'remote' && value.source_connection_id).map(value => value.device_id));
  for (const connection of connections) {
    // A device-default alias is not another account.
    if (connection.kind === 'remote' && !connection.source_connection_id &&
        accountDevices.has(connection.device_id)) continue;
    const key = /^[a-f0-9]{64}$/.test(connection.account_key || '')
      ? 'account:' + connection.account_key : connection.id;
    const group = groups.get(key) || [];
    group.push(connection); groups.set(key, group);
  }
  return [...groups].map(([id, members]) => {
    members.sort((a, b) => Number(!(a.available && (!model || a.models.some(value => value.id === model)))) -
      Number(!(b.available && (!model || b.models.some(value => value.id === model)))) ||
      Number(a.kind !== 'local') - Number(b.kind !== 'local') || a.id.localeCompare(b.id));
    const route = members[0];
    if (!id.startsWith('account:')) return route;
    const ready = members.filter(value => value.available);
    const models = [...new Map((ready.length ? ready : members).flatMap(value => value.models)
      .map(value => [value.provider + ':' + value.id, value])).values()];
    return {...route, id, routing_connection_id: route.id, connection_ids: members.map(value => value.id), models, available: ready.length > 0};
  });
}
module.exports = { selectModelConnection, resolveNativeModelConnection, prepareNativeCodexResumeEnvironment, flattenModelConnections };
