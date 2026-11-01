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
  return available.length === 1 ? { status: 'selected', connection_id: available[0].id }
    : { status: available.length ? 'choice-required' : 'setup-required', connection_id: null };
}
module.exports = { selectModelConnection };
