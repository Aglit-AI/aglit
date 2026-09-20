/** Select human-facing backend text without flattening transport or routing metadata. */
export function readableToolSummary(value: unknown, depth = 0): string | null {
  if (depth > 10 || value == null) return null;
  if (typeof value === 'string') {
    let text = value.replace(/\s*\[Tool Execution ID: [^\]]+\]/gu, '').trim();
    if (!text) return null;
    if (/^[{[]/u.test(text)) {
      try {
        return readableToolSummary(JSON.parse(text), depth + 1);
      } catch {
        // Incomplete structured payloads are not useful preview prose.
        if (/^[{[]\s*["{[]/u.test(text)) return null;
      }
    }
    // Some MCP-facing tools append a complete machine-readable payload after a
    // useful sentence. The model still needs that payload, but the timeline does
    // not: keep the prose and leave the JSON available in tool details.
    const structuredSuffix = text.match(/\n\s*\n([[{][\s\S]*)$/u);
    if (structuredSuffix?.index !== undefined) {
      try {
        JSON.parse(structuredSuffix[1]);
        text = text.slice(0, structuredSuffix.index).trim();
      } catch {
        // Keep ordinary prose containing braces or incomplete diagnostic output.
      }
    }
    return text.length > 600 ? `${text.slice(0, 600)}…` : text;
  }
  if (Array.isArray(value)) {
    for (const item of value.slice(0, 20)) {
      const summary = readableToolSummary(item, depth + 1);
      if (summary) return summary;
    }
    return null;
  }
  if (typeof value !== 'object') return null;
  const record = value as Record<string, unknown>;
  for (const key of ['error', 'summary', 'inspectionSummary', 'message', 'response', 'text']) {
    const summary = readableToolSummary(record[key], depth + 1);
    if (summary) return summary;
  }
  for (const key of ['structuredContent', 'result', 'content']) {
    const summary = readableToolSummary(record[key], depth + 1);
    if (summary) return summary;
  }
  return null;
}
