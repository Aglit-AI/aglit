import { promises as fs } from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { backupSkills, restoreSkills } from './skills-backup';
jest.mock('../../utils/path-manager', () => ({
  PathManager: { getUserDataPath: () => '/unused' },
}));
describe('skill snapshot recovery', () => {
  let root: string;
  beforeEach(async () => {
    root = await fs.mkdtemp(path.join(os.tmpdir(), 'skill-backup-test-'));
    process.env.AGLIT_SKILLS_BACKUP_DIRECTORY = root;
  });
  afterEach(async () => {
    delete process.env.AGLIT_SKILLS_BACKUP_DIRECTORY;
    await fs.rm(root, { recursive: true, force: true });
  });
  it('restores only the matching store and preserves explicit clear tombstones', async () => {
    await backupSkills('agent:a', { text: 'Recipe' });
    expect(await restoreSkills('agent:a')).toEqual({ text: 'Recipe' });
    expect(await restoreSkills('agent:b')).toBeNull();
    await backupSkills('agent:a', { text: null });
    expect(await restoreSkills('agent:a')).toEqual({ text: null });
  });
  it('rejects corrupted snapshots instead of loading damaged content', async () => {
    await backupSkills('agent:a', { text: 'Recipe' });
    const [dir] = await fs.readdir(root);
    const file = path.join(root, dir, 'latest.json');
    const value = JSON.parse(await fs.readFile(file, 'utf8'));
    value.data = '{"text":"changed"}';
    await fs.writeFile(file, JSON.stringify(value));
    expect(await restoreSkills('agent:a')).toBeNull();
  });
});
