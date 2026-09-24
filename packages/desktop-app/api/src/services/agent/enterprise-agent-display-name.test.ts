import managedDevices from '../../../../../public-api/src/worker/managed-device-registry.json';
import {
  isSlugDerivedAgentDisplayName,
  resolveEnterpriseAgentDisplayName,
} from './enterprise-agent-display-name';

describe('resolveEnterpriseAgentDisplayName', () => {
  it('returns restored primary worker names for canonical enterprise assistant ids', () => {
    expect(resolveEnterpriseAgentDisplayName('meridian-lucas')).toBe('Merdy');
    expect(resolveEnterpriseAgentDisplayName('handshake-lucas-agent')).toBe('Handy');
    expect(resolveEnterpriseAgentDisplayName('reddit-lucas-agent')).toBe('Reddy');
    expect(resolveEnterpriseAgentDisplayName('xai-lucas-agent')).toBe('Xari');
  });

  it('returns restored primary worker names for imported enterprise ids', () => {
    expect(resolveEnterpriseAgentDisplayName('import6ce4fd8b7a_meridian-lucas')).toBe('Merdy');
  });

  it('supports the legacy lucas-prefix enterprise alias', () => {
    expect(resolveEnterpriseAgentDisplayName('lucas-meridian-agent')).toBe('Merdy');
  });

  it('returns undefined for non-enterprise ids', () => {
    expect(resolveEnterpriseAgentDisplayName('root-agent')).toBeUndefined();
  });

  it('maps managed device agent ids to the device display name', () => {
    expect(resolveEnterpriseAgentDisplayName('aglit-agle-agent')).toBe('Agle');
    expect(resolveEnterpriseAgentDisplayName('aglit-iris-agent')).toBe('Iris');
  });

  it('treats title-cased managed device ids as slug-derived names', () => {
    expect(isSlugDerivedAgentDisplayName('aglit-agle-agent', 'Aglit Agle Agent')).toBe(true);
    expect(isSlugDerivedAgentDisplayName('aglit-agle-agent', 'Agle')).toBe(false);
  });
});


describe('canonical managed employee names', () => {
  it('uses the registry name for every assigned primary agent and local root alias', () => {
    const oldId = process.env.AGLIT_REMOTE_ACCESS_DEVICE_ID;
    const oldName = process.env.AGLIT_REMOTE_ACCESS_DEVICE_NAME;
    try {
      for (const device of managedDevices) {
        process.env.AGLIT_REMOTE_ACCESS_DEVICE_ID = device.deviceId;
        process.env.AGLIT_REMOTE_ACCESS_DEVICE_NAME = 'Stale local alias';
        expect(resolveEnterpriseAgentDisplayName('root-agent')).toBe(device.deviceName);
        for (const workspace of device.workspaces ?? []) {
          if ('primaryAssistantAgentId' in workspace && workspace.primaryAssistantAgentId?.startsWith('aglit-')) {
            expect(resolveEnterpriseAgentDisplayName(workspace.primaryAssistantAgentId)).toBe(device.deviceName);
          }
        }
      }
    } finally {
      if (oldId === undefined) delete process.env.AGLIT_REMOTE_ACCESS_DEVICE_ID;
      else process.env.AGLIT_REMOTE_ACCESS_DEVICE_ID = oldId;
      if (oldName === undefined) delete process.env.AGLIT_REMOTE_ACCESS_DEVICE_NAME;
      else process.env.AGLIT_REMOTE_ACCESS_DEVICE_NAME = oldName;
    }
  });
});
