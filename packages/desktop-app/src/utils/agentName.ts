export function generateDefaultAgentName(): string {
  const now = new Date();

  const pad = (value: number): string => value.toString().padStart(2, '0');
  const timestamp = `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())} ${pad(now.getHours())}:${pad(now.getMinutes())}:${pad(now.getSeconds())}`;

  return `New Agent ${timestamp}`;
}

export function ensureAgentName(name?: string | null): string {
  const trimmed = name?.trim();
  return trimmed && trimmed.length > 0 ? trimmed : generateDefaultAgentName();
}
