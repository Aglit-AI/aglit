// Frame complete native JSON values before exposing any protocol output. String
// escapes and nested arrays/objects can span arbitrary stdout chunks.
export function tryParseCompleteProviderJsonBuffer(
  buffer: string
): { value: any; rest: string } | null {
  const trimmed = buffer.trimStart();
  if (!trimmed || (trimmed[0] !== '{' && trimmed[0] !== '[')) return null;
  let depth = 0;
  let inString = false;
  let isEscaped = false;
  for (let i = 0; i < trimmed.length; i += 1) {
    const ch = trimmed[i];
    if (inString) {
      if (isEscaped) isEscaped = false;
      else if (ch === '\\') isEscaped = true;
      else if (ch === '"') inString = false;
      continue;
    }
    if (ch === '"') {
      inString = true;
      continue;
    }
    if (ch === '{' || ch === '[') {
      depth += 1;
      continue;
    }
    if (ch === '}' || ch === ']') {
      depth -= 1;
      if (depth === 0) {
        try {
          return { value: JSON.parse(trimmed.slice(0, i + 1)), rest: trimmed.slice(i + 1) };
        } catch {
          return null;
        }
      }
    }
  }
  return null;
}

export function consumeProviderJsonEvents(buffer: string, emit: (event: any) => void): string {
  while (true) {
    const parsed = tryParseCompleteProviderJsonBuffer(buffer);
    if (parsed) {
      emit(parsed.value);
      buffer = parsed.rest;
      continue;
    }
    // Preserve the existing handler's ability to skip complete diagnostic/banner
    // lines before the next native JSON event. Never emit their raw text.
    const trimmed = buffer.trimStart();
    if (trimmed && trimmed[0] !== '{' && trimmed[0] !== '[') {
      const newline = buffer.indexOf('\n');
      if (newline !== -1) {
        buffer = buffer.slice(newline + 1);
        continue;
      }
    }
    return buffer;
  }
}
