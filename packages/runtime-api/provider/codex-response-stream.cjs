/** Public app-server response events. Transport and tool execution stay with the host. */
function projectCodexResponse(message) {
  const params = message?.params;
  if (!params) return [];
  if (message.method === 'item/agentMessage/delta' && typeof params.delta === 'string') {
    return [{ type: 'text_delta', delta: params.delta, id: params.itemId }];
  }
  if (message.method !== 'item/completed') return [];
  const item = params.item;
  if (item?.type === 'agentMessage' && typeof item.id === 'string' && typeof item.text === 'string') {
    return [{ type: 'message', id: item.id, text: item.text, phase: item.phase,
      threadId: params.threadId, turnId: params.turnId }];
  }
  if (item?.type === 'reasoning' && typeof item.id === 'string' && Array.isArray(item.summary)) {
    const text = item.summary.filter(value => typeof value === 'string').join('\n');
    return text ? [{ type: 'reasoning', id: item.id, text }] : [];
  }
  return [];
}
module.exports = { projectCodexResponse };
