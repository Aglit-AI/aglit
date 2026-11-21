// Platform-neutral receipts. Hosts supply only authenticated, persisted identities.
const { buildRemoteBrowserRoutePath } = require('@aglit-ai/types/generated/runtime-api-types');
const record = value => value && typeof value === 'object' && !Array.isArray(value) ? value : {};
const taskTicket = value => typeof value === 'string' && /^[A-Z][A-Z0-9]*-[1-9][0-9]*$/.test(value);
const text = value => typeof value === 'string' && value.trim() ? value.trim() : undefined;
function delegationMessage({senderName, recipientName, deviceId, employeeId, sessionId, taskId, ticketId, message}) {
  if (![senderName, recipientName, deviceId, employeeId, sessionId, taskId, message].every(text)) return {};
  return { taskMessage: {senderName, destinationLabel: `${recipientName}${taskTicket(ticketId) ? ` (${ticketId})` : ''}`, message},
    navigation: {kind:'chat', path:buildRemoteBrowserRoutePath('employeeChat', {employeeId, sessionId, deviceId}), deviceId, employeeId, sessionId} };
}
function delegationCompletion(binding, outcome) {
  const envelope = record(record(outcome).run);
  const run = envelope.run ? record(envelope.run) : envelope;
  if (!taskTicket(binding.ticketId) || record(outcome).success !== true || run.id !== binding.runId || run.taskId !== binding.taskId ||
      run.chatSessionId !== binding.sessionId || run.status !== 'succeeded') return null;
  const eventId = `employee-completed:${binding.deviceId}:${binding.taskId}:${binding.runId}`;
  const navigation = delegationMessage({...binding, senderName:binding.employeeName, recipientName:binding.originName, message:'Completed'}).navigation;
  if (!navigation) return null;
  const label = binding.ticketId;
  return {id:eventId, role:'system', content:`${binding.employeeName} completed task ${label}`, finalized:true,
    messageType:'message', timestamp:new Date(), metadata:{source:'task_lifecycle', reportedTaskCompletion:true,
      taskLifecycle:{eventId,action:'completed',actorLabel:binding.employeeName,taskId:binding.taskId,
        ...(binding.ticketId ? {ticketId:binding.ticketId}:{}),navigation}}};
}
exports.delegationMessage = delegationMessage;
exports.delegationCompletion = delegationCompletion;
