export const decodeCodexMarkersForPlainText = (text: string): string => {
  if (typeof text !== 'string' || text.length === 0) return '';
  if (!text.includes('&lt;')) return text;
  return text.replace(/&lt;(\/?[^<>]+)&gt;/g, (_match, inner) => `<${inner}>`);
};

export const stripCodexBoldWrapper = (text: string): string => {
  if (typeof text !== 'string') return '';
  const trimmed = text.trim();
  const match = trimmed.match(/^\*\*([\s\S]+?)\*\*$/);
  return match ? match[1].trim() : text;
};

export const hasMarkdown = (content: string): boolean => {
  if (typeof content !== 'string') return false;
  const markdownPatterns = [
    /^#{1,6}\s/m,
    /\*\*[^*]+\*\*/,
    /\*[^*]+\*/,
    /`[^`]+`/,
    /```[\s\S]*?```/,
    /^\s*[-*+]\s/m,
    /^\s*\d+\.\s/m,
    /\[([^\]]+)\]\(([^)]+)\)/,
    /!\[([^\]]*)\]\(([^)]+)\)/,
    /^\s*\|.+\|\s*$/m,
    /^\s*\|?[\s:-]+\|[\s|:-]*$/m,
    /<img\b[^>]*>/i,
    /^>\s/m,
    /aglit-ai(?:-[a-z]+)?:\/\/session\//,
  ];
  return markdownPatterns.some(pattern => pattern.test(content));
};
