import { findRetiredPackageTaskCopy, shouldInstallManagerTask } from './manager-task-installation';

const task = { installOnManager: { teamId: 'aglit-squad', agentId: 'aglit-mike-agent' } };
const teams = [{ id: 'aglit-squad', managerDeviceId: 'mike-device' }];
const assignments = [{ agentId: 'aglit-mike-agent', primaryLaptopDeviceId: 'mike-device' }];
const base = { task, teams, assignments, selectedAgents: null };

describe('manager-scoped task installation', () => {
  it('installs on the configured manager device', () => {
    expect(shouldInstallManagerTask({ ...base, localDeviceId: 'mike-device' })).toBe(true);
  });

  it('denies an engineer device and an unknown device', () => {
    expect(shouldInstallManagerTask({ ...base, localDeviceId: 'engineer-device' })).toBe(false);
    expect(shouldInstallManagerTask({ ...base, localDeviceId: undefined })).toBe(false);
  });

  it('denies missing or inconsistent manager assignments', () => {
    expect(shouldInstallManagerTask({ ...base, localDeviceId: 'mike-device', assignments: [] })).toBe(false);
    expect(shouldInstallManagerTask({ ...base, localDeviceId: 'mike-device', assignments: [
      { agentId: 'aglit-mike-agent', primaryLaptopDeviceId: 'engineer-device' },
    ] })).toBe(false);
    expect(shouldInstallManagerTask({ ...base, localDeviceId: 'mike-device', selectedAgents: new Set(['aglit-miki-agent']) })).toBe(false);
  });

  it('denies malformed restrictions without changing unrelated templates', () => {
    expect(shouldInstallManagerTask({ ...base, task: { installOnManager: null }, localDeviceId: 'mike-device' })).toBe(false);
    expect(shouldInstallManagerTask({ ...base, task: {}, localDeviceId: 'engineer-device' })).toBe(true);
  });
});

describe('retired manager schedule provenance', () => {
  const retired = [{
    id: 'aglit-squad-weekly-retro',
    source: { slug: 'aglit-workspace' },
    reason: 'retired' as const,
  }];
  const parseSlug = (url: string) => url === 'package://aglit-workspace' ? 'aglit-workspace' : null;

  it('matches the exact managed or imported package resource', () => {
    expect(findRetiredPackageTaskCopy({
      managedSource: { slug: 'aglit-workspace', resourceId: 'aglit-squad-weekly-retro' },
    }, retired, parseSlug)).toBe(retired[0]);
    expect(findRetiredPackageTaskCopy({
      importSource: { sourceUrl: 'package://aglit-workspace', taskId: 'aglit-squad-weekly-retro' },
    }, retired, parseSlug)).toBe(retired[0]);
  });

  it('does not retire a matching title or a different package', () => {
    expect(findRetiredPackageTaskCopy({ name: 'Weekly Retro' }, retired, parseSlug)).toBeNull();
    expect(findRetiredPackageTaskCopy({
      managedSource: { slug: 'another-workspace', resourceId: 'aglit-squad-weekly-retro' },
    }, retired, parseSlug)).toBeNull();
  });
});