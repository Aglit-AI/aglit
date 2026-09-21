export const splitSseBuffer = (buffer: string): { segments: string[]; remainder: string } => {
  const parts = buffer.split(/\r?\n\r?\n/);
  return {
    segments: parts.slice(0, -1),
    remainder: parts.at(-1) ?? '',
  };
};

export const parseSseJsonData = (segment: string): Record<string, unknown> | null => {
  const data = segment
    .split(/\r?\n/)
    .map(line => line.trim())
    .filter(line => line.startsWith('data:'))
    .map(line => line.slice(5).trimStart())
    .join('\n')
    .trim();

  if (!data) {
    return null;
  }
  const parsed: unknown = JSON.parse(data);
  return parsed && typeof parsed === 'object' && !Array.isArray(parsed)
    ? (parsed as Record<string, unknown>)
    : null;
};
