/** Describe literal regex alternatives without changing the meaning of complex patterns. */
export function describeSearchQuery(query: string, isPattern: boolean): string {
  const terms = [''];
  const syntax = '.*+?^${}()[]';
  if (isPattern) {
    for (let index = 0; index < query.length; index += 1) {
      const character = query[index];
      if (character === '\\') {
        const escaped = query[++index];
        if (!escaped || !`${syntax}|\\`.includes(escaped)) return `regex “${query}”`;
        terms[terms.length - 1] += escaped;
      } else if (character === '|') {
        terms.push('');
      } else if (syntax.includes(character)) {
        return `regex “${query}”`;
      } else {
        terms[terms.length - 1] += character;
      }
    }
    if (terms.some(term => !term)) return `regex “${query}”`;
  } else {
    terms[0] = query;
  }
  return new Intl.ListFormat('en', { style: 'long', type: 'disjunction' }).format(
    terms.map(term => `“${term}”`)
  );
}

export function truncatePathPrefix(path: string, limit = 64): string {
  if (path.length <= limit) return path;
  const suffix = path.split(/[\\/]/u).filter(Boolean).slice(-3).join('/');
  return suffix.length <= limit - 2 ? `…/${suffix}` : `…${suffix.slice(1 - limit)}`;
}
