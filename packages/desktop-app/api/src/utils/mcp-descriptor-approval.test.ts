import { shouldDisableMcpDescriptorApprovalForTool } from './mcp-descriptor-approval';

describe('shouldDisableMcpDescriptorApprovalForTool', () => {
  it('disables descriptor approvals for p1_avatar', () => {
    expect(shouldDisableMcpDescriptorApprovalForTool('p1_avatar')).toBe(true);
  });

  it('disables descriptor approvals for p1_system', () => {
    expect(shouldDisableMcpDescriptorApprovalForTool('p1_system')).toBe(true);
  });

  it('keeps descriptor approvals for other tools', () => {
    expect(shouldDisableMcpDescriptorApprovalForTool('p1_browser')).toBe(false);
    expect(shouldDisableMcpDescriptorApprovalForTool('custom_web_google_docs')).toBe(false);
  });
});
