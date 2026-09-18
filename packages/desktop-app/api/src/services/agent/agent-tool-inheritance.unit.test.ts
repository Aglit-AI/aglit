/// <reference types="jest" />
import { resolveInheritedAgentTools } from './agent-tool-inheritance';

describe('employee tool inheritance', () => {
  const base = {
    toolIds: ['p1_terminal', 'p1_passwords'] as any,
    toolIdToAgentSpecificToolContext: {
      p1_terminal: { requires_approval: true },
      p1_passwords: { requires_approval: true },
    },
  };
  it('replaces base tools and removes context for tools no longer selected', () => {
    const result = resolveInheritedAgentTools(base, { toolIds: ['p1_file'] as any });
    expect(result.toolIds).toEqual(['p1_file']);
    expect(result.toolIdToAgentSpecificToolContext).toEqual({});
    expect(base.toolIds).toEqual(['p1_terminal', 'p1_passwords']);
  });
  it('inherits only when a child omits its tool selection', () => {
    expect(resolveInheritedAgentTools(base, {}).toolIds).toEqual(base.toolIds);
    expect(resolveInheritedAgentTools(base, { toolIds: [] }).toolIds).toEqual([]);
  });
  it('keeps approval context on a retained tool and applies explicit child settings', () => {
    const result = resolveInheritedAgentTools(base, {
      toolIds: ['p1_terminal'] as any,
      toolIdToAgentSpecificToolContext: { p1_terminal: { allowed_actions: ['list'] } },
    });
    expect(result.toolIdToAgentSpecificToolContext).toEqual({
      p1_terminal: {
        requires_approval: true,
        allowed_actions: ['list'],
      },
    });
  });
});
