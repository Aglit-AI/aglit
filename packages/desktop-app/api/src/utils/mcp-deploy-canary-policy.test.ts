import {
  assertDeployCanaryCall,
  resolveMcpCatalogToolIds,
  selectDeployCanaryAgent,
  selectDeployCanaryAgentFromManagedResources,
} from './mcp-deploy-canary-policy';
import { addFrameworkParamsToSchema } from './tool-reason-schema';

describe('restricted deployment MCP canary', () => {
  it('prefers a visible configured non-root default, then deterministic managed employee', () => {
    const managed = { managedSource: { type: 'employee' } };
    const agents = [
      { id: 'z-manager', ...managed },
      { id: 'a-ic', ...managed },
      { id: 'root-agent', isDefault: true },
      { id: 'hidden', isDefault: true, hidden: true },
    ];
    expect(selectDeployCanaryAgent({ success: true, agents })).toBe('a-ic');
    expect(
      selectDeployCanaryAgent({
        success: true,
        agents: [...agents, { id: 'actual-manager', isDefault: true }],
      })
    ).toBe('actual-manager');
  });
  it('fails without metadata or configured visible employees instead of falling back to root', () => {
    for (const metadata of [
      null,
      { success: false, agents: [] },
      {
        success: true,
        agents: [
          { id: 'root-agent', isDefault: true },
          { id: 'hidden', isDefault: true, hidden: true },
          { id: 'unmanaged' },
        ],
      },
    ]) {
      expect(() => selectDeployCanaryAgent(metadata)).toThrow();
    }
  });
  it('selects code-owned employees without requiring a duplicate mutable agent record', () => {
    expect(
      selectDeployCanaryAgentFromManagedResources([
        { agent: { id: 'root-agent', isDefault: true } },
        { agent: { id: 'aglit-agle-agent', managedSource: { type: 'employee' } } },
      ])
    ).toBe('aglit-agle-agent');
  });
  it('selects only the employee assigned to the local managed device', () => {
    const entries = [
      { agent: { id: 'a-remote', managedSource: { type: 'employee' } } },
      { agent: { id: 'z-local', managedSource: { type: 'employee' } } },
    ];
    expect(
      selectDeployCanaryAgentFromManagedResources(entries, new Set(['z-local']))
    ).toBe('z-local');
    expect(() =>
      selectDeployCanaryAgentFromManagedResources(entries, new Set(['missing']))
    ).toThrow('No configured visible non-root employee');
  });
  it('excludes core extras only in explicit canary mode and rejects broader supplied config', () => {
    expect(resolveMcpCatalogToolIds(['p1_system'], ['p1_phone', 'p1_todo'], true)).toEqual([
      'p1_system',
    ]);
    expect(resolveMcpCatalogToolIds(['p1_system'], ['p1_phone', 'p1_todo'], false)).toEqual([
      'p1_system',
      'p1_phone',
      'p1_todo',
    ]);
    for (const supplied of [null, [], ['p1_browser'], ['p1_system', 'p1_file']]) {
      expect(() => resolveMcpCatalogToolIds(supplied, [], true)).toThrow();
    }
  });
  it('rejects mutating, unknown, alias-conflicting, or unreasoned calls before backend execution', () => {
    const args = { action: 'computer_metrics', x_aglit_ai_tool_reason: 'Verify deployment' };
    expect(() => assertDeployCanaryCall('p1_system', args)).not.toThrow();
    expect(() => assertDeployCanaryCall('p1_system', args, 'computer_metrics')).not.toThrow();
    expect(() => assertDeployCanaryCall('p1_phone', args)).toThrow();
    expect(() => assertDeployCanaryCall('p1_system', args, 'respond_to_user')).toThrow();
    expect(() =>
      assertDeployCanaryCall('p1_system', { ...args, action: 'respond_to_user' })
    ).toThrow();
    for (const reason of [undefined, '', '   ']) {
      expect(() =>
        assertDeployCanaryCall('p1_system', { ...args, x_aglit_ai_tool_reason: reason })
      ).toThrow();
    }
    const schema = addFrameworkParamsToSchema(
      { type: 'object', properties: {}, required: [] },
      { requiredParams: ['x_aglit_ai_tool_reason'] }
    );
    expect(schema.required).toContain('x_aglit_ai_tool_reason');
    expect(schema.properties?.x_aglit_ai_tool_reason?.minLength).toBe(1);
  });
});
