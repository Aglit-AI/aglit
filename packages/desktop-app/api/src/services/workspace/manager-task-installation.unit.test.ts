import { findRetiredPackageTaskCopy, shouldInstallManagerTask } from './manager-task-installation';

describe('manager cadence installation', () => {
  const base = {
    task: { installOnManager: { teamId: 'squad', agentId: 'manager' } },
    teams: [{ id: 'squad', managerDeviceId: 'manager-device' }],
    assignments: [{ agentId: 'manager', primaryLaptopDeviceId: 'manager-device' }],
    selectedAgents: null,
  };

  it('installs only on the registered manager device', () => {
    expect(shouldInstallManagerTask({ ...base, localDeviceId: 'manager-device' })).toBe(true);
    expect(shouldInstallManagerTask({ ...base, localDeviceId: 'engineer-device' })).toBe(false);
    expect(shouldInstallManagerTask({ ...base, localDeviceId: undefined })).toBe(false);
  });

  it('denies absent or inconsistent assignment and deselected managers', () => {
    expect(
      shouldInstallManagerTask({ ...base, localDeviceId: 'manager-device', assignments: [] })
    ).toBe(false);
    expect(
      shouldInstallManagerTask({
        ...base,
        localDeviceId: 'manager-device',
        assignments: [{ agentId: 'manager', primaryLaptopDeviceId: 'engineer-device' }],
      })
    ).toBe(false);
    expect(
      shouldInstallManagerTask({
        ...base,
        localDeviceId: 'manager-device',
        selectedAgents: new Set(['engineer']),
      })
    ).toBe(false);
  });

  it('denies malformed markers and leaves unrestricted tasks available', () => {
    expect(
      shouldInstallManagerTask({
        ...base,
        task: { installOnManager: null },
        localDeviceId: 'manager-device',
      })
    ).toBe(false);
    expect(shouldInstallManagerTask({ ...base, task: {}, localDeviceId: 'engineer-device' })).toBe(
      true
    );
  });
});

describe('cadence retirement provenance', () => {
  const retired = [
    { id: 'weekly-retro', source: { slug: 'workspace' }, reason: 'retired' as const },
  ];
  const parseSlug = (url: string) => (url === 'package://workspace' ? 'workspace' : null);

  it('matches package identity for managed and imported copies', () => {
    expect(
      findRetiredPackageTaskCopy(
        { managedSource: { slug: 'workspace', resourceId: 'weekly-retro' } },
        retired,
        parseSlug
      )
    ).toBe(retired[0]);
    expect(
      findRetiredPackageTaskCopy(
        { importSource: { sourceUrl: 'package://workspace', taskId: 'weekly-retro' } },
        retired,
        parseSlug
      )
    ).toBe(retired[0]);
  });

  it('preserves unrelated tasks despite a matching name, ID or category', () => {
    expect(
      findRetiredPackageTaskCopy(
        { id: 'weekly-retro', name: 'Weekly Retro', categories: ['manager-cadence'] },
        retired,
        parseSlug
      )
    ).toBeNull();
    expect(
      findRetiredPackageTaskCopy(
        { managedSource: { slug: 'other', resourceId: 'weekly-retro' } },
        retired,
        parseSlug
      )
    ).toBeNull();
    expect(
      findRetiredPackageTaskCopy(
        { managedSource: { slug: 'workspace', resourceId: 'other' } },
        retired,
        parseSlug
      )
    ).toBeNull();
  });
});
