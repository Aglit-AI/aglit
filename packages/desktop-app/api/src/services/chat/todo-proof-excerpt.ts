/** Keep terminal fallback proof readable without changing the audited source result. */
export const excerptTerminalProof = (result: unknown, claim: string): unknown => {
  const terms = [...new Set(claim.toLowerCase().match(/[a-z][a-z0-9_-]{3,}/g) ?? [])];
  const excerpt = (text: string): string => {
    const lines = text.replace(/\x1b\[[0-?]*[ -/]*[@-~]/g, '').split('\n');
    if (lines.length <= 12 && text.length <= 2400) return lines.join('\n');
    let anchor = lines.length - 1;
    let best = 0;
    for (let index = 0; index < lines.length; index += 1) {
      const line = lines[index].toLowerCase();
      const score = terms.filter(term => line.includes(term)).length +
        (/\b(pass(?:ed)?|success(?:ful)?|verified|exit(?: code)?|error|fail(?:ed)?)\b/.test(line) ? 2 : 0);
      if (score > 0 && score >= best) { best = score; anchor = index; }
    }
    const start = Math.max(0, Math.min(anchor - 5, lines.length - 12));
    const end = Math.min(lines.length, start + 12);
    return [
      ...(start ? ['[' + start + ' earlier lines omitted]'] : []),
      ...lines.slice(start, end).map(line => line.length > 200 ? line.slice(0, 200) + '…' : line),
      ...(end < lines.length ? ['[' + (lines.length - end) + ' later lines omitted]'] : []),
    ].join('\n');
  };
  const visit = (value: unknown, depth: number): unknown => {
    if (typeof value === 'string') {
      if (depth === 0 && /^[\s]*[\[{]/.test(value)) {
        try { return JSON.stringify(visit(JSON.parse(value), depth + 1)); } catch { /* Plain transcript. */ }
      }
      return excerpt(value);
    }
    if (depth >= 8 || value === null || typeof value !== 'object') return value;
    if (Array.isArray(value)) return value.map(item => visit(item, depth + 1));
    return Object.fromEntries(Object.entries(value).map(([key, child]) => [key, visit(child, depth + 1)]));
  };
  return visit(result, 0);
};
