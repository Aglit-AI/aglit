/** Connections must come from fresh, authorized discovery; IDs grant no access. */
function selectModelConnection(connections, preferred, model) {
  const eligible = connection => connection.available && connection.models.length > 0 &&
    (!model || connection.models.some(entry => entry.id === model));
  if (preferred) {
    const selected = connections.find(connection => connection.id === preferred);
    return selected && eligible(selected)
      ? { status: 'selected', connection_id: selected.id }
      : { status: 'preferred-unavailable', connection_id: null };
  }
  const available = connections.filter(eligible);
  available.sort((a,b) => Number(a.kind !== 'local') - Number(b.kind !== 'local') ||
    Number(a.id.startsWith('local:pool:')) - Number(b.id.startsWith('local:pool:')) || a.id.localeCompare(b.id));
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
module.exports = { selectModelConnection, resolveNativeModelConnection };
