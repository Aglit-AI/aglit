export function ensureAskPrefix(agentName: string | undefined, message: string): string {
  const trimmedMessage = message.trim();
  const trimmedName = agentName?.trim();

  if (!trimmedMessage || !trimmedName) {
    return trimmedMessage;
  }

  const prefix = `Ask ${trimmedName}, `;

  if (trimmedMessage.toLowerCase().startsWith(prefix.toLowerCase())) {
    return trimmedMessage;
  }

  return `${prefix}${trimmedMessage}`;
}
