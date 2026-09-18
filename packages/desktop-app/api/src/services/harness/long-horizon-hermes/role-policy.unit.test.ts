import { assertLongHorizonRoleCall } from './role-policy';

describe('LongHorizon MCP role isolation', () => {
  it('allows independent proof inspection but rejects mutations and unknown calls', () => {
    for (const role of ['manager', 'auditor', 'final_response']) {
      expect(() => assertLongHorizonRoleCall(role, 'p1_file', { action: 'view' })).not.toThrow();
      expect(() =>
        assertLongHorizonRoleCall(role, 'p1_file', { action: 'image_to_text' })
      ).not.toThrow();
      expect(() => assertLongHorizonRoleCall(role, 'p1_file', { action: 'write' })).toThrow();
      if (role !== 'auditor')
        expect(() => assertLongHorizonRoleCall(role, 'p1_todo', { action: 'mark_done' })).toThrow();
      expect(() => assertLongHorizonRoleCall(role, 'p1_terminal', { action: 'execute' })).toThrow();
      expect(() => assertLongHorizonRoleCall(role, 'custom_tool', {})).toThrow();
    }
  });
  it('allows execution and delegation while reserving handoff for an audited role', () => {
    expect(() =>
      assertLongHorizonRoleCall('executor', 'p1_employee', { action: 'run' })
    ).not.toThrow();
    expect(() =>
      assertLongHorizonRoleCall('executor', 'p1_todo', { action: 'mark_done' })
    ).toThrow();
    expect(() =>
      assertLongHorizonRoleCall('executor', 'p1_system', { action: 'respond_to_user' })
    ).toThrow();
    expect(() =>
      assertLongHorizonRoleCall('executor', 'p1_system', { action: 'execute_tools' })
    ).toThrow();
    expect(() =>
      assertLongHorizonRoleCall('handoff', 'p1_system', { action: 'respond_to_user' })
    ).not.toThrow();
    expect(() => assertLongHorizonRoleCall('handoff', 'p1_employee', { action: 'run' })).toThrow();
  });
  it('assigns creation to the manager and completion to the auditor exclusively', () => {
    for (const role of ['manager', 'executor', 'auditor', 'final_response', 'handoff']) {
      for (const action of ['view', 'add', 'mark_done']) {
        const call = () => assertLongHorizonRoleCall(role, 'p1_todo', { action });
        const allowed =
          action === 'view' ||
          (role === 'manager' && action === 'add') ||
          (role === 'auditor' && action === 'mark_done');
        if (allowed) expect(call).not.toThrow();
        else expect(call).toThrow();
      }
    }
  });
  it('allows factual spoken acknowledgement and execution updates without releasing audit handoff', () => {
    for (const role of ['manager', 'executor']) {
      expect(() => assertLongHorizonRoleCall(role, 'p1_system', { action: 'speak' })).not.toThrow();
      expect(() =>
        assertLongHorizonRoleCall(role, 'p1_system', { action: 'respond_to_user' })
      ).toThrow();
    }
    expect(() => assertLongHorizonRoleCall('auditor', 'p1_system', { action: 'speak' })).toThrow();
  });
  it('preserves regular harness calls and rejects invalid role values', () => {
    expect(() =>
      assertLongHorizonRoleCall(undefined, 'p1_system', { action: 'respond_to_user' })
    ).not.toThrow();
    expect(() => assertLongHorizonRoleCall('invalid', 'p1_file', { action: 'view' })).toThrow();
  });
});
