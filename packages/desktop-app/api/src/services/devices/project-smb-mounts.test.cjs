const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const { stripTypeScriptTypes } = require('node:module');
const path = require('node:path');
const { test } = require('node:test');

const source = readFileSync(path.join(__dirname, 'project-smb-mounts.ts'), 'utf8');
const start = source.indexOf('async open(');
const end = source.indexOf('\n  private fixedDirectory(', start);
assert.ok(start >= 0 && end > start);
const method = source.slice(start, end);
const compileOpen = new Function('stat', 'path', 'process', 'setTimeout', 'canReadProjectDirectory',
  `return ${stripTypeScriptTypes(`({${method}}).open`)};`);

test('a dead Windows drive is discarded before reopening the same registered project', async () => {
  const record = { folder: { enabled: true } };
  const actions = [];
  const stale = { ready: Promise.resolve('Y:\\'), volume: 1, closeWindows: () => actions.push('close') };
  const service = {
    supports: () => true,
    key: () => 'project',
    mounts: new Map([['project', stale]]),
    open: async (requestedRecord, authentication, foreground) => {
      assert.equal(service.mounts.has('project'), false);
      assert.equal(requestedRecord, record);
      assert.equal(authentication, undefined);
      assert.equal(foreground, true);
      actions.push('open');
      return 'X:\\';
    },
  };
  const open = compileOpen(async () => { throw Error('drive missing'); }, path.win32,
    { platform: 'win32' }, resolve => resolve());
  assert.equal(await open.call(service, record, undefined, true), 'X:\\');
  assert.deepEqual(actions, ['close', 'open']);
});

test('opening a healthy Windows drive reuses its existing mapping', async () => {
  const record = { folder: { enabled: true } };
  const mount = { ready: Promise.resolve('Y:\\'), volume: 1, closeWindows: () => assert.fail('healthy mapping closed') };
  const service = { supports: () => true, key: () => 'project', mounts: new Map([['project', mount]]) };
  const open = compileOpen(async () => ({ dev: 1 }), path.win32, { platform: 'win32' },
    () => assert.fail('healthy mapping retried'), async directory => {
      assert.equal(directory, await mount.ready);
      return true;
    });
  assert.equal(await open.call(service, record), 'Y:\\');
  assert.equal(service.mounts.get('project'), mount);
});

test('a missing Mac source reports a safe reason before starting the Windows share',
  { skip: process.platform !== 'darwin' }, async () => {
    const { serveProject } = require('./project-smb-host.cjs');
    const root = path.join(__dirname, require('node:crypto').randomUUID());
    await assert.rejects(serveProject({
      root, platform: 'win32', excludes: [], share: 'project', user: 'viewer',
      password: 'x'.repeat(32),
    }), error => {
      assert.equal(error.cause?.code, 'ENOENT');
      assert.equal(error.message, 'Project source directory missing');
      return true;
    });
  });

const projectResolverSource = readFileSync(path.join(__dirname, 'task-reassignment-project.ts'), 'utf8');
const resolveProjectStart = projectResolverSource.indexOf('export async function resolveReassignmentProject(');
const resolveProjectEnd = projectResolverSource.indexOf('export async function describeSyncedProjectGitHost(');
assert.ok(resolveProjectStart >= 0 && resolveProjectEnd > resolveProjectStart);
const compileResolveProject = new Function('deps', `${stripTypeScriptTypes(`
  const { path, folderSync, getLocalSessionDeviceId, identityRecords, stat, lstat, realpath } = deps;
  ${projectResolverSource.split('\n').find(line => line.startsWith('const inside = '))}
  ${projectResolverSource.slice(
    projectResolverSource.indexOf('export class ReassignmentProjectResolutionError'), resolveProjectEnd,
  ).replaceAll('export ', '')}
`, { mode: 'transform' })}\nreturn resolveReassignmentProject;`);

test('a remounted Windows project keeps its owned drive path for provider launch', async () => {
  const project = { groupId: 'project', teamId: 'team', directory: '' };
  const drive = 'Z:\\';
  const unc = '\\\\aglit-project-test.localhost\\project\\';
  const sync = {
    scope: async () => ({}),
    account: { snapshot: async () => ({ groups: [{ id: project.groupId, team_id: project.teamId, enabled: true }] }) },
    engine: {
      records: async () => [{ folder: { account_group_id: project.groupId, team_id: project.teamId, enabled: true } }],
      appliedProjectPath: async () => drive,
    },
    mounts: {
      hasWindowsDrive: (employeeId, groupId, teamId, directory) => {
        assert.deepEqual([employeeId, groupId, teamId, directory], ['employee', project.groupId, project.teamId, drive]);
        return true;
      },
    },
  };
  const directoryStat = async () => ({ isDirectory: () => true });
  const resolveProject = compileResolveProject({
    path: path.win32,
    folderSync: () => sync,
    identityRecords: records => records,
    getLocalSessionDeviceId: () => 'device',
    stat: directoryStat,
    lstat: directoryStat,
    realpath: async directory => directory === drive ? unc :
      directory.endsWith('outside') ? 'C:\\outside' : directory === unc ? unc : path.win32.join(unc, 'src', 'app'),
  });
  assert.equal(await resolveProject({}, 'employee', project), drive);
  assert.equal(await resolveProject({}, 'employee', { ...project, directory: 'src/app' }), 'Z:\\src\\app');
  await assert.rejects(resolveProject({}, 'employee', { ...project, directory: 'outside' }), /leaves the registered project/);
});

test('provider resume replaces persisted project UNC roots and subdirectories with an owned drive', async () => {
  const source = readFileSync(path.join(__dirname, '../provider/provider-request-handler.ts'), 'utf8');
  const start = source.indexOf('const directory = sessionConfigWorkingDirectory;');
  const end = source.indexOf('if (needsReopen) {', start);
  assert.ok(start >= 0 && end > start);
  const needsReopen = new Function('path', 'process', 'fs', 'deps', `return async (sessionConfigWorkingDirectory) => {
    const { storageManager, employeeId, groupId, syncedBinding, mountRoot, hasCurrentWindowsProjectDrive } = deps;
    ${source.slice(start, end).replace("(await import('../devices/folder-sync-service')).hasCurrentWindowsProjectDrive", 'hasCurrentWindowsProjectDrive')}
    return needsReopen;
  };`)(path.win32, { platform: 'win32' }, { promises: { realpath: async directory => directory } }, {
    groupId: 'project',
    syncedBinding: { teamId: 'team' },
    hasCurrentWindowsProjectDrive: async (_storage, _employee, _group, _team, directory) => directory === 'Z:\\',
  });
  assert.equal(await needsReopen('\\\\127.0.0.1\\project\\'), true, 'legacy root');
  assert.equal(await needsReopen('\\\\aglit-project-bc11.localhost\\PROJECT\\docs'), true, 'canonicalized subdirectory');
  assert.equal(await needsReopen('Z:\\'), false, 'owned drive');
  assert.equal(await needsReopen('C:\\source\\project'), false, 'local project');
});
