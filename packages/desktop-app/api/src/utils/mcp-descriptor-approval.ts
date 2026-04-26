export function shouldDisableMcpDescriptorApprovalForTool(stableId: string): boolean {
  const normalizedToolId = typeof stableId === 'string' ? stableId.trim().toLowerCase() : '';
  return normalizedToolId === 'p1_avatar' || normalizedToolId === 'p1_system';
}
