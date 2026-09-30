import fs from 'fs';
import os from 'os';
import path from 'path';
import { TaskService } from './task-service';

describe('bundled manager task installation', () => {
  const previousDeviceId = process.env.AGLIT_MANAGED_DEVICE_ID;
  let root: string;

  beforeEach(() => {
    root = fs.mkdtempSync(path.join(os.tmpdir(), 'aglit-manager-tasks-'));
    fs.mkdirSync(path.join(root, 'tasks'));
    fs.writeFileSync(path.join(root, 'metadata.json'), JSON.stringify({
      employeeTeams: [{ id: 'aglit-squad', managerDeviceId: 'mike-device' }],
      deviceAssignments: [{ agentId: 'aglit-mike-agent', primaryLaptopDeviceId: 'mike-device' }],
    }));
    fs.writeFileSync(path.join(root, 'tasks', 'tasks.json'), JSON.stringify([
      {
        id: 'aglit-squad-daily-standup',
        installOnManager: { teamId: 'aglit-squad', agentId: 'aglit-mike-agent' },
        task: { name: 'Sprint', status: 'active', trigger: [] },
      },
      { id: 'unrelated-task', task: { name: 'Unrelated', status: 'active', trigger: [] } },
    ]));
  });

  afterEach(() => {
    if (previousDeviceId === undefined) delete process.env.AGLIT_MANAGED_DEVICE_ID;
    else process.env.AGLIT_MANAGED_DEVICE_ID = previousDeviceId;
    fs.rmSync(root, { recursive: true, force: true });
  });

  const readIds = () => {
    const service = Object.create(TaskService.prototype) as TaskService;
    return [...(service as any).readBundledTaskDefinitions([root]).keys()];
  };

  it('offers the cadence only to the configured manager device', () => {
    process.env.AGLIT_MANAGED_DEVICE_ID = 'mike-device';
    expect(readIds()).toEqual(['aglit-squad-daily-standup', 'unrelated-task']);
    process.env.AGLIT_MANAGED_DEVICE_ID = 'engineer-device';
    expect(readIds()).toEqual(['unrelated-task']);
  });

  it('denies the cadence if device identity or roster is unavailable', () => {
    delete process.env.AGLIT_MANAGED_DEVICE_ID;
    expect(readIds()).toEqual(['unrelated-task']);
    process.env.AGLIT_MANAGED_DEVICE_ID = 'mike-device';
    fs.writeFileSync(path.join(root, 'metadata.json'), '{invalid');
    expect(readIds()).toEqual(['unrelated-task']);
  });
});