export function ensureAskPrefix(_agentName: string | undefined, message: string): string {
  // Prefix not desired anymore; just normalize whitespace.
  return message.trim();
}
