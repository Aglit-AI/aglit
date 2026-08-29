import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { PathManager } from './path-manager';

describe('PathManager.getCloudflaredBinaryCandidates', () => {
  it('does not include userData/bin fallback paths', () => {
    const candidates = PathManager.getCloudflaredBinaryCandidates();
    const binaryNames =
      process.platform === 'win32' ? ['cloudflared.exe', 'cloudflared'] : ['cloudflared'];
    const userDataPath = PathManager.getUserDataPath();

    binaryNames.forEach(binaryName => {
      const fallbackPath = path.resolve(path.join(userDataPath, 'bin', binaryName));
      expect(candidates).not.toContain(fallbackPath);
    });
  });

  it('includes the bundled runtime node_modules cloudflared path when runtime root is available', () => {
    const runtimeRoot = PathManager.getCanonicalRuntimeRoot();
    if (!runtimeRoot) {
      return;
    }

    const candidates = PathManager.getCloudflaredBinaryCandidates();
    const binaryNames =
      process.platform === 'win32' ? ['cloudflared.exe', 'cloudflared'] : ['cloudflared'];

    binaryNames.forEach(binaryName => {
      const expectedPath = path.resolve(
        path.join(runtimeRoot, 'node_modules', 'cloudflared', 'bin', binaryName)
      );
      expect(candidates).toContain(expectedPath);
    });
  });
});

describe('PathManager.getCanonicalRuntimeRoot', () => {
  const originalRuntimeRoot = process.env.AGLIT_RUNTIME_ROOT;
  const originalNodeEnv = process.env.NODE_ENV;

  afterEach(() => {
    if (originalRuntimeRoot === undefined) {
      delete process.env.AGLIT_RUNTIME_ROOT;
    } else {
      process.env.AGLIT_RUNTIME_ROOT = originalRuntimeRoot;
    }
    if (originalNodeEnv === undefined) {
      delete process.env.NODE_ENV;
    } else {
      process.env.NODE_ENV = originalNodeEnv;
    }
  });

  it('accepts runtime roots with dist-electron and node_modules even when bundled node is absent', () => {
    const tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'aglit-runtime-root-no-node-'));
    fs.mkdirSync(path.join(tempRoot, 'dist-electron'), { recursive: true });
    fs.mkdirSync(path.join(tempRoot, 'node_modules'), { recursive: true });

    process.env.AGLIT_RUNTIME_ROOT = tempRoot;
    process.env.NODE_ENV = 'production';

    expect(PathManager.getCanonicalRuntimeRoot()).toBe(path.resolve(tempRoot));
  });

  it('accepts runtime roots that include dist-electron/runtime/node', () => {
    const tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'aglit-runtime-root-valid-'));
    const runtimeNodeName = process.platform === 'win32' ? 'node.exe' : 'node';
    fs.mkdirSync(path.join(tempRoot, 'dist-electron', 'runtime'), { recursive: true });
    fs.mkdirSync(path.join(tempRoot, 'node_modules'), { recursive: true });
    fs.writeFileSync(path.join(tempRoot, 'dist-electron', 'runtime', runtimeNodeName), 'node');

    process.env.AGLIT_RUNTIME_ROOT = tempRoot;
    process.env.NODE_ENV = 'production';

    expect(PathManager.getCanonicalRuntimeRoot()).toBe(path.resolve(tempRoot));
  });

  it('falls back to Resources/app when app.asar.unpacked lacks node_modules', () => {
    const tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'aglit-resources-runtime-'));
    const tempResources = path.join(tempRoot, 'Resources');
    const runtimeNodeName = process.platform === 'win32' ? 'node.exe' : 'node';
    fs.mkdirSync(path.join(tempResources, 'app.asar.unpacked', 'dist-electron', 'runtime'), {
      recursive: true,
    });
    fs.writeFileSync(
      path.join(tempResources, 'app.asar.unpacked', 'dist-electron', 'runtime', runtimeNodeName),
      'node'
    );
    fs.mkdirSync(path.join(tempResources, 'app', 'dist-electron', 'runtime'), {
      recursive: true,
    });
    fs.mkdirSync(path.join(tempResources, 'app', 'node_modules'), { recursive: true });
    fs.writeFileSync(
      path.join(tempResources, 'app', 'dist-electron', 'runtime', runtimeNodeName),
      'node'
    );

    process.env.AGLIT_RUNTIME_ROOT = tempResources;
    process.env.NODE_ENV = 'production';

    expect(PathManager.getCanonicalRuntimeRoot()).toBe(path.join(tempResources, 'app'));
  });
});

describe('PathManager.getMCPStandalonePath', () => {
  const originalNodeEnv = process.env.NODE_ENV;
  const originalSupervisedGeneration = process.env.AGLIT_SUPERVISED_GENERATION;
  const originalElectronDistDir = process.env.AGLIT_ELECTRON_DIST_DIR;

  afterEach(() => {
    jest.restoreAllMocks();
    if (originalNodeEnv === undefined) delete process.env.NODE_ENV;
    else process.env.NODE_ENV = originalNodeEnv;
    if (originalSupervisedGeneration === undefined) delete process.env.AGLIT_SUPERVISED_GENERATION;
    else process.env.AGLIT_SUPERVISED_GENERATION = originalSupervisedGeneration;
    if (originalElectronDistDir === undefined) delete process.env.AGLIT_ELECTRON_DIST_DIR;
    else process.env.AGLIT_ELECTRON_DIST_DIR = originalElectronDistDir;
  });

  it('uses the current workspace MCP build instead of a stale runtime-emulation copy in dev', () => {
    const workspaceRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'aglit-mcp-workspace-'));
    const workspaceMcpPath = path.join(
      workspaceRoot,
      'packages',
      'desktop-app',
      'dist-dev-electron',
      'desktop-app',
      'standalone',
      'mcp-stdio-server.js'
    );
    fs.mkdirSync(path.dirname(workspaceMcpPath), { recursive: true });
    fs.writeFileSync(workspaceMcpPath, 'workspace mcp');

    process.env.NODE_ENV = 'development';
    delete process.env.AGLIT_SUPERVISED_GENERATION;
    process.env.AGLIT_ELECTRON_DIST_DIR = 'dist-dev-electron';
    jest.spyOn(PathManager, 'findWorkspaceRoot').mockReturnValue(workspaceRoot);

    expect(PathManager.getMCPStandalonePath()).toBe(workspaceMcpPath);
  });
});

describe('PathManager.getScreenCaptureHelperPath', () => {
  const originalRuntimeRoot = process.env.AGLIT_RUNTIME_ROOT;
  const originalNodeEnv = process.env.NODE_ENV;
  const originalHelperPath = process.env.AGLIT_SCK_HELPER_PATH;

  afterEach(() => {
    if (originalRuntimeRoot === undefined) delete process.env.AGLIT_RUNTIME_ROOT;
    else process.env.AGLIT_RUNTIME_ROOT = originalRuntimeRoot;
    if (originalNodeEnv === undefined) delete process.env.NODE_ENV;
    else process.env.NODE_ENV = originalNodeEnv;
    if (originalHelperPath === undefined) delete process.env.AGLIT_SCK_HELPER_PATH;
    else process.env.AGLIT_SCK_HELPER_PATH = originalHelperPath;
  });

  it('prefers the promoted runtime generation over the canonical application bundle', () => {
    const runtimeRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'aglit-helper-generation-'));
    const helperPath = path.join(
      runtimeRoot,
      'dist-electron',
      'desktop-app',
      'bin',
      'screen-capture-helper.app',
      'Contents',
      'MacOS',
      'screen-capture-helper'
    );
    fs.mkdirSync(path.dirname(helperPath), { recursive: true });
    fs.mkdirSync(path.join(runtimeRoot, 'node_modules'), { recursive: true });
    fs.writeFileSync(helperPath, 'generation helper');

    process.env.AGLIT_RUNTIME_ROOT = runtimeRoot;
    process.env.NODE_ENV = 'production';
    delete process.env.AGLIT_SCK_HELPER_PATH;

    expect(PathManager.getScreenCaptureHelperPath()).toBe(helperPath);
    expect(PathManager.getScreenCaptureHelperCandidates()[0]).toBe(helperPath);
  });
});
