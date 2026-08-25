export const buildKnowledgeMacro = (key: string, fallback?: string): string => {
  if (fallback && fallback.trim().length > 0) {
    return `\${knowledge:${key} || '${fallback.replace(/'/g, "\\'")}'}`;
  }
  return `\${knowledge:${key}}`;
};
