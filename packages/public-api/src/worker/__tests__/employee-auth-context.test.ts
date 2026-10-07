import {
  alignResolvedEmployeeAuthContext,
  applyEmployeeAuthAgent,
  resolveEmployeeAuthContext,
} from '../remote-access/employee-auth-context';

const configuredTeamId = '5c380cb04542b8c3a1d56ae108cd7c7d';

describe('device-scoped employee auth presentation', () => {
  it('aligns duplicate metadata for the verified employee without changing another agent', () => {
    const context = {
      primaryAssistantAgentId: 'aglit-mike-agent',
      primaryAssistantName: 'Mike',
    };
    const payload = {
      selectedDeviceId: '17c125cde5b5f413',
      resolvedAgentId: 'aglit-mike-agent',
      resolvedAgentName: 'Agle',
    };
    expect(alignResolvedEmployeeAuthContext(payload, context, configuredTeamId).resolvedAgentName).toBe('Mike');
    const other = { ...payload, resolvedAgentId: 'other-agent' };
    expect(alignResolvedEmployeeAuthContext(other, context, configuredTeamId)).toBe(other);
    const unknown = { ...payload, selectedDeviceId: 'unknown' };
    expect(alignResolvedEmployeeAuthContext(unknown, context, configuredTeamId)).toBe(unknown);
  });
  it('aligns runtime deviceId payloads and ignores conflicting device identities', () => {
    const context = {
      primaryAssistantAgentId: 'aglit-mike-agent',
      primaryAssistantName: 'Mike',
    };
    const payload = {
      deviceId: '17c125cde5b5f413',
      resolvedAgentId: 'aglit-mike-agent',
      resolvedAgentName: 'Agle',
    };
    expect(alignResolvedEmployeeAuthContext(payload, context, configuredTeamId).resolvedAgentName).toBe('Mike');
    const conflict = { ...payload, selectedDeviceId: '6274c588cc041450' };
    expect(alignResolvedEmployeeAuthContext(conflict, context, configuredTeamId)).toBe(conflict);
  });

  it('forwards the employee binding instead of a stale workspace agent', () => {
    const target = new URL(
      'https://runtime.example/remote-access/api/auth?deviceId=6274c588cc041450&agentId=aglit-mike-agent'
    );
    applyEmployeeAuthAgent(target, configuredTeamId);
    expect(target.searchParams.get('agentId')).toBe('aglit-agle-agent');
    expect(target.searchParams.get('deviceId')).toBe('6274c588cc041450');
  });

  it('does not create an agent binding for unknown scope', () => {
    const target = new URL('https://runtime.example/remote-access/api/auth?deviceId=unknown');
    applyEmployeeAuthAgent(target, configuredTeamId);
    expect(target.searchParams.has('agentId')).toBe(false);
    applyEmployeeAuthAgent(target, null);
    expect(target.searchParams.has('agentId')).toBe(false);
  });
  it('replaces workspace manager identity with the selected employee', () => {
    const result = {
      primaryAssistantAgentId: 'aglit-mike-agent',
      primaryAssistantName: 'Mike',
      primaryAssistantShortDescription: 'Manager',
      primaryAssistantExamplePhrases: ['Delegate work'],
      ...resolveEmployeeAuthContext(
        { deviceId: '6274c588cc041450', deviceName: 'Agle' },
        configuredTeamId
      ),
    };
    expect(result.primaryAssistantAgentId).toBe('aglit-agle-agent');
    expect(result.primaryAssistantName).toBe('Agle');
    expect(result.primaryAssistantShortDescription).toBe('Aglit software engineer');
    expect(result.primaryAssistantExamplePhrases).not.toContain('Delegate work');
  });

  it('retains the actual manager when its device is selected', () => {
    expect(
      resolveEmployeeAuthContext({ deviceId: '17c125cde5b5f413', deviceName: 'Mike' }, configuredTeamId)
    ).toMatchObject({ primaryAssistantAgentId: 'aglit-mike-agent', primaryAssistantName: 'Mike' });
  });

  it('clears inherited names when an older device record has no name', () => {
    expect({
      primaryAssistantName: 'Mike',
      ...resolveEmployeeAuthContext({ deviceId: '6274c588cc041450' }, configuredTeamId),
    }).toMatchObject({ primaryAssistantAgentId: 'aglit-agle-agent', primaryAssistantName: '' });
  });

  it('does not infer an employee from device name or a different workspace', () => {
    expect(
      resolveEmployeeAuthContext({ deviceId: 'unknown', deviceName: 'Agle' }, configuredTeamId)
    ).toBeUndefined();
    expect(
      resolveEmployeeAuthContext(
        { deviceId: '6274c588cc041450', deviceName: 'Agle' },
        'other-workspace'
      )
    ).toBeUndefined();
  });
});
