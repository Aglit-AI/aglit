import { promises as fs } from 'fs';
import {
  getManagedWorkspaceDeviceAssignments,
  listPackageReferences,
} from '../../../../workspace/workspace-service';
import { omitRetiredWorkspaceSelectors, resolveWorkspaceScope } from './workspace-scope';

jest.mock('fs', () => ({ promises: { readFile: jest.fn() } }));
jest.mock('../../../../workspace/workspace-service', () => ({
  listPackageReferences: jest.fn(),
  getManagedWorkspaceDeviceAssignments: jest.fn(),
}));
jest.mock('../../../../chat/session-config-utils', () => ({
  getLocalSessionDeviceId: () => 'current-device',
}));
const storage = {
  getFullFilePath: jest.fn(() => '/session-config.json'),
} as any;
const context = { agentId: 'source', sessionId: 'existing-chat' } as any;
const references = listPackageReferences as jest.Mock;
const readFile = fs.readFile as jest.Mock;
beforeEach(() => {
  jest.clearAllMocks();
  references.mockResolvedValue([]);
  (getManagedWorkspaceDeviceAssignments as jest.Mock).mockResolvedValue([]);
  readFile.mockRejectedValue(new Error('absent'));
});

it('uses the existing session workspace even with other configured team references', async () => {
  readFile.mockResolvedValue(JSON.stringify({ workspaceId: 'team-a' }));
  references.mockResolvedValue([
    { id: 'team-b', enabled: true },
    { id: 'team-a', enabled: true },
  ]);
  await expect(resolveWorkspaceScope(storage, {}, context)).resolves.toEqual({
    workspaceId: 'team-a',
    defaultWorkspaceId: undefined,
    workspaceIdSource: 'session',
  });
});
it('resolves one configured workspace without a caller selector', async () => {
  references.mockResolvedValue([
    { id: 'team-a', enabled: true },
    { id: 'retired', enabled: false },
  ]);
  await expect(resolveWorkspaceScope(storage, {}, context)).resolves.toEqual({
    workspaceId: 'team-a',
    defaultWorkspaceId: 'team-a',
    workspaceIdSource: 'default',
  });
});
it('routes sessionless settings to the single configured device team without a selector', async () => {
  references.mockResolvedValue([{ id: 'team-a' }, { id: 'team-b' }]);
  (getManagedWorkspaceDeviceAssignments as jest.Mock).mockImplementation(async (_storage, id) => [
    {
      primaryLaptopDeviceId: id === 'team-a' ? 'current-device' : 'another-device',
    },
  ]);
  await expect(resolveWorkspaceScope(storage, {}, context)).resolves.toEqual({
    workspaceId: 'team-a',
    defaultWorkspaceId: 'team-a',
    workspaceIdSource: 'default',
  });
});
it('rejects ambiguous references instead of guessing by company or freshness', async () => {
  references.mockResolvedValue([
    { id: 'team-a', companyId: 'aglit.ai', slug: 'aglit-workspace' },
    { id: 'team-b' },
  ]);
  await expect(resolveWorkspaceScope(storage, {}, context)).rejects.toThrow('ambiguous');
});
it.each([{ workspaceId: 'foreign' }, { _defaultWorkspaceId: 'foreign' }])(
  'ignores caller overrides and resolves the configured team: %j',
  async args => {
    references.mockResolvedValue([{ id: 'team-a', enabled: true }]);
    await expect(resolveWorkspaceScope(storage, args, context)).resolves.toMatchObject({
      workspaceId: 'team-a',
    });
    expect(references).toHaveBeenCalled();
  }
);

it('drops retired selectors while preserving action and other fields for normal validation', () => {
  expect(
    omitRetiredWorkspaceSelectors({
      action: 'list',
      workspaceId: null,
      workspace_id: 'foreign',
      defaultWorkspaceId: 'foreign',
      default_workspace_id: 'foreign',
      _defaultWorkspaceId: 'foreign',
      strict_workspace_scope: true,
      unknown_input: 'invalid',
    })
  ).toEqual({ action: 'list', unknown_input: 'invalid' });
});
