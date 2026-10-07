/** @jest-environment node */
import fs from 'fs';
import os from 'os';
import path from 'path';
import { logWorkspaceServiceTrace } from './workspace-service-trace';
import { PathManager } from '../../utils/path-manager';

describe('workspace trace retention', () => {
  let root: string;
  const oldPath = process.env.AGLIT_WORKSPACE_TRACE_LOG_PATH;
  const oldFlag = process.env.AGLIT_WORKSPACE_SERVICE_TRACE;
  beforeEach(() => {
    root = fs.mkdtempSync(path.join(os.tmpdir(), 'aglit-workspace-trace-'));
    delete process.env.AGLIT_WORKSPACE_TRACE_LOG_PATH;
    delete process.env.AGLIT_WORKSPACE_SERVICE_TRACE;
    jest.spyOn(console, 'info').mockImplementation(() => {});
    jest.spyOn(console, 'warn').mockImplementation(() => {});
  });
  afterEach(() => {
    if (oldPath === undefined) delete process.env.AGLIT_WORKSPACE_TRACE_LOG_PATH;
    else process.env.AGLIT_WORKSPACE_TRACE_LOG_PATH = oldPath;
    if (oldFlag === undefined) delete process.env.AGLIT_WORKSPACE_SERVICE_TRACE;
    else process.env.AGLIT_WORKSPACE_SERVICE_TRACE = oldFlag;
    jest.restoreAllMocks();
    fs.rmSync(root, { recursive: true, force: true });
  });
  it('keeps tracing opt-in', () => {
    logWorkspaceServiceTrace('disabled');
    expect(console.info).not.toHaveBeenCalled();
    expect(fs.readdirSync(root)).toEqual([]);
  });
  it('records configured diagnostic events', () => {
    const file = path.join(root, 'trace.log');
    process.env.AGLIT_WORKSPACE_TRACE_LOG_PATH = file;
    logWorkspaceServiceTrace('loaded', { count: 3 });
    expect(JSON.parse(fs.readFileSync(file, 'utf8'))).toMatchObject({ source: 'service', event: 'loaded', count: 3 });
  });
  it('bounds repeated traces to the current file and one backup, retaining the inode', () => {
    const file = path.join(root, 'trace.log');
    process.env.AGLIT_WORKSPACE_TRACE_LOG_PATH = file;
    fs.writeFileSync(file, Buffer.alloc(PathManager.MANAGED_STARTUP_LOG_MAX_BYTES));
    const inode = fs.statSync(file).ino;
    logWorkspaceServiceTrace('first');
    expect(fs.statSync(file).ino).toBe(inode);
    expect(fs.statSync(file + '.1').size).toBe(PathManager.MANAGED_STARTUP_LOG_MAX_BYTES);
    fs.truncateSync(file, PathManager.MANAGED_STARTUP_LOG_MAX_BYTES);
    logWorkspaceServiceTrace('second');
    expect(fs.readdirSync(root).sort()).toEqual(['trace.log', 'trace.log.1']);
    expect(JSON.parse(fs.readFileSync(file, 'utf8')).event).toBe('second');
  });
  it('reclaims a legacy oversized trace without making another oversized copy', () => {
    const file = path.join(root, 'trace.log');
    process.env.AGLIT_WORKSPACE_TRACE_LOG_PATH = file;
    fs.writeFileSync(file, 'legacy');
    fs.truncateSync(file, PathManager.MANAGED_STARTUP_LOG_COPY_MAX_BYTES + 1);
    logWorkspaceServiceTrace('recovered');
    expect(fs.statSync(file).size).toBeLessThan(1024);
    expect(fs.existsSync(file + '.1')).toBe(false);
    expect(JSON.parse(fs.readFileSync(file, 'utf8')).event).toBe('recovered');
  });
  it('does not interrupt workspace work when the trace path cannot be written', () => {
    process.env.AGLIT_WORKSPACE_TRACE_LOG_PATH = root;
    expect(() => logWorkspaceServiceTrace('loaded')).not.toThrow();
  });
});
