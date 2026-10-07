import {
  getManagedWorkspaceDeviceAssignments,
  listPackageReferences,
} from '../../../../workspace/workspace-service';
import { getConfiguredTeamId, requireConfiguredTeamId } from './workspace-scope';

jest.mock('../../../../workspace/workspace-service', () => ({
  listPackageReferences: jest.fn(),
  getManagedWorkspaceDeviceAssignments: jest.fn(),
}));
jest.mock('../../../../chat/session-config-utils', () => ({
  getLocalSessionDeviceId: () => 'current-device',
}));
const storage = {} as any;
const references = listPackageReferences as jest.Mock;
const assignments = getManagedWorkspaceDeviceAssignments as jest.Mock;

beforeEach(() => {
  jest.clearAllMocks();
  references.mockResolvedValue([]);
  assignments.mockResolvedValue([]);
});

it('resolves the configured team assigned to the current device', async () => {
  references.mockResolvedValue([{ id: 'team-b', enabled: true }, { id: 'team-a', enabled: true }]);
  assignments.mockImplementation(async (_storage, id) => [
    { primaryLaptopDeviceId: id === 'team-a' ? 'current-device' : 'another-device' },
  ]);
  await expect(getConfiguredTeamId(storage)).resolves.toBe('team-a');
});

it('resolves one enabled team and excludes disabled references', async () => {
  references.mockResolvedValue([{ id: 'team-a', enabled: true }, { id: 'retired', enabled: false }]);
  await expect(getConfiguredTeamId(storage)).resolves.toBe('team-a');
  expect(assignments).toHaveBeenCalledTimes(1);
  expect(assignments).toHaveBeenCalledWith(storage, 'team-a');
});

it('denies ambiguous references rather than guessing from company or freshness', async () => {
  references.mockResolvedValue([
    { id: 'team-a', companyId: 'aglit.ai', slug: 'aglit-team', updatedAt: '2099-01-01' },
    { id: 'team-b' },
  ]);
  await expect(getConfiguredTeamId(storage)).rejects.toThrow('ambiguous');
});

it('denies a device assigned to multiple teams', async () => {
  references.mockResolvedValue([{ id: 'team-a' }, { id: 'team-b' }]);
  assignments.mockResolvedValue([{ primaryLaptopDeviceId: 'current-device' }]);
  await expect(getConfiguredTeamId(storage)).rejects.toThrow('ambiguous');
});

it('returns no configured team when configuration is absent', async () => {
  await expect(getConfiguredTeamId(storage)).resolves.toBeUndefined();
});

it('requires configured team identity for team operations', async () => {
  await expect(requireConfiguredTeamId(storage)).rejects.toThrow('not configured');
  references.mockResolvedValue([{ id: 'team-a', enabled: true }]);
  await expect(requireConfiguredTeamId(storage)).resolves.toBe('team-a');
});
