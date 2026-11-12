/** A single original tool image is a snapshot, without claiming a live target. */
export function toolResultImage(result: unknown): string | undefined {
  if (!result || typeof result !== 'object') return undefined;
  const content = (result as { content?: unknown }).content;
  if (!Array.isArray(content)) return undefined;
  const images = content.filter(item => item && typeof item === 'object' && item.type === 'image');
  if (images.length !== 1) return undefined;
  const { mimeType, data } = images[0];
  if (!['image/png', 'image/jpeg', 'image/webp', 'image/gif'].includes(mimeType) ||
      typeof data !== 'string' || !data || data.length > 14 * 1024 * 1024 ||
      !/^[A-Za-z0-9+/]+={0,2}$/.test(data)) return undefined;
  return `data:${mimeType};base64,${data}`;
}
