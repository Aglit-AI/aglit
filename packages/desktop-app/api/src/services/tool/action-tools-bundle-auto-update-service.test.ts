import { createHash } from 'crypto';
import * as fs from 'fs';
import { promises as fsPromises } from 'fs';
import * as os from 'os';
import * as path from 'path';

import AdmZip from 'adm-zip';

import {
  runActionToolsBundleAutoUpdateOnce,
  type ActionToolsAutoUpdateConfig,
  verifyActionToolsPackageImports,
} from './action-tools-bundle-auto-update-service';

const PACKAGE_IDS = ['tools', 'app-tools', 'device-tools'] as const;

function sha256File(filePath: string): string {
  const content = fs.readFileSync(filePath);
  return createHash('sha256').update(content).digest('hex');
}

async function createTempDir(prefix: string): Promise<string> {
  return fsPromises.mkdtemp(path.join(os.tmpdir(), prefix));
}

async function writeJson(filePath: string, value: unknown): Promise<void> {
  await fsPromises.mkdir(path.dirname(filePath), { recursive: true });
  await fsPromises.writeFile(filePath, `${JSON.stringify(value, null, 2)}\n`, 'utf8');
}

async function createToolPackageDir(
  rootDir: string,
  packageId: (typeof PACKAGE_IDS)[number],
  suffix: string
): Promise<void> {
  const toolId = `custom_${packageId.replace(/-tools$/, '')}_${suffix}`;
  const toolDir = path.join(rootDir, packageId, toolId);
  await fsPromises.mkdir(toolDir, { recursive: true });
  await writeJson(path.join(toolDir, 'metadata.json'), {
    name: `${packageId}-${suffix}`,
    description: `${packageId} test tool`,
    categories: ['Test'],
    inputSchema: {
      type: 'object',
      properties: {},
      required: [],
    },
    outputSchema: {
      type: 'object',
      properties: {},
      required: [],
    },
    entryPoint: 'main.js',
    language: 'javascript',
  });
  await fsPromises.writeFile(
    path.join(toolDir, 'main.js'),
    `module.exports=${JSON.stringify(suffix)};\n`,
    'utf8'
  );
}

function buildArchiveZip(options: {
  packageRootsDir: string;
  outputZipPath: string;
  includeRootDir?: string;
}): void {
  const zip = new AdmZip();
  for (const packageId of PACKAGE_IDS) {
    const localDir = path.join(options.packageRootsDir, packageId);
    if (!fs.existsSync(localDir)) {
      continue;
    }
    const zipPath = options.includeRootDir ? `${options.includeRootDir}/${packageId}` : packageId;
    zip.addLocalFolder(localDir, zipPath);
  }
  zip.writeZip(options.outputZipPath);
}

function buildSinglePackageZip(options: { packageRoot: string; outputZipPath: string }): void {
  const zip = new AdmZip();
  zip.addLocalFolder(options.packageRoot);
  zip.writeZip(options.outputZipPath);
}

function asFileUrl(filePath: string): string {
  return `file://${filePath}`;
}

describe('action-tools bundle auto-update service', () => {
  it('applies archive payload and skips unchanged manifest on repeat', async () => {
    const fixtureDir = await createTempDir('aglit-action-tools-fixture-');
    const userDataPath = await createTempDir('aglit-action-tools-userdata-');
    const archivePath = path.join(fixtureDir, 'action-tools-bundle.zip');
    const manifestPath = path.join(fixtureDir, 'action-tools-manifest.json');

    for (const packageId of PACKAGE_IDS) {
      await createToolPackageDir(fixtureDir, packageId, 'v1');
    }

    buildArchiveZip({
      packageRootsDir: fixtureDir,
      outputZipPath: archivePath,
      includeRootDir: 'action-tools',
    });

    await writeJson(manifestPath, {
      version: '2026.03.17.1',
      archive: {
        url: asFileUrl(archivePath),
        sha256: sha256File(archivePath),
        rootDir: 'action-tools',
        packageIds: PACKAGE_IDS,
      },
    });

    const config: ActionToolsAutoUpdateConfig = {
      enabled: true,
      intervalMs: 60_000,
      manifestUrl: asFileUrl(manifestPath),
      githubManifestAssetName: 'action-tools-manifest.json',
    };

    const onToolsUpdated = jest.fn(async () => undefined);

    const firstRun = await runActionToolsBundleAutoUpdateOnce({
      userDataPath,
      config,
      onToolsUpdated,
    });

    expect(firstRun.applied).toBe(true);
    expect(firstRun.appliedPackages.sort()).toEqual([...PACKAGE_IDS].sort());
    expect(onToolsUpdated).toHaveBeenCalledTimes(1);

    for (const packageId of PACKAGE_IDS) {
      const installedRoot = path.join(userDataPath, 'action-tools', packageId);
      expect(fs.existsSync(installedRoot)).toBe(true);
      const entries = fs.readdirSync(installedRoot);
      expect(entries.length).toBeGreaterThan(0);
    }

    const secondRun = await runActionToolsBundleAutoUpdateOnce({
      userDataPath,
      config,
      onToolsUpdated,
    });

    expect(secondRun.applied).toBe(false);
    expect(secondRun.skippedReason).toBe('unchanged');
    expect(onToolsUpdated).toHaveBeenCalledTimes(1);
  });

  it('applies package bundle updates when manifest changes', async () => {
    const fixtureDir = await createTempDir('aglit-action-tools-fixture-');
    const userDataPath = await createTempDir('aglit-action-tools-userdata-');
    const packageRoot = path.join(fixtureDir, 'tools');
    const zipPathV1 = path.join(fixtureDir, 'tools-v1.zip');
    const zipPathV2 = path.join(fixtureDir, 'tools-v2.zip');
    const manifestPath = path.join(fixtureDir, 'action-tools-manifest.json');

    await createToolPackageDir(fixtureDir, 'tools', 'v1');
    buildSinglePackageZip({ packageRoot, outputZipPath: zipPathV1 });

    await writeJson(manifestPath, {
      version: '1.0.0',
      packages: {
        tools: {
          url: asFileUrl(zipPathV1),
          sha256: sha256File(zipPathV1),
        },
      },
    });

    const config: ActionToolsAutoUpdateConfig = {
      enabled: true,
      intervalMs: 60_000,
      manifestUrl: asFileUrl(manifestPath),
      githubManifestAssetName: 'action-tools-manifest.json',
    };

    await runActionToolsBundleAutoUpdateOnce({
      userDataPath,
      config,
    });

    const installedToolRoot = path.join(userDataPath, 'action-tools', 'tools', 'custom_web_v1');
    expect(fs.existsSync(installedToolRoot)).toBe(true);

    await fsPromises.rm(path.join(fixtureDir, 'tools'), { recursive: true, force: true });
    await createToolPackageDir(fixtureDir, 'tools', 'v2');
    buildSinglePackageZip({ packageRoot, outputZipPath: zipPathV2 });

    await writeJson(manifestPath, {
      version: '1.0.1',
      packages: {
        tools: {
          url: asFileUrl(zipPathV2),
          sha256: sha256File(zipPathV2),
        },
      },
    });

    const secondRun = await runActionToolsBundleAutoUpdateOnce({
      userDataPath,
      config,
    });

    expect(secondRun.applied).toBe(true);
    expect(secondRun.version).toBe('1.0.1');

    const v2Root = path.join(userDataPath, 'action-tools', 'tools', 'custom_web_v2');
    expect(fs.existsSync(v2Root)).toBe(true);
  });

  it('fails import sanity check when package has unresolved relative imports', async () => {
    const fixtureDir = await createTempDir('aglit-action-tools-fixture-');
    const packageRoot = path.join(fixtureDir, 'tools');

    await createToolPackageDir(fixtureDir, 'tools', 'broken');
    const brokenMainPath = path.join(packageRoot, 'custom_web_broken', 'main.js');
    await fsPromises.writeFile(
      brokenMainPath,
      "import '../definitely-missing-aglit-module.js';\nexport default 'broken';\n",
      'utf8'
    );

    await expect(verifyActionToolsPackageImports(packageRoot, 'tools (bundle)')).rejects.toThrow(
      'Action-tools import sanity check failed for tools (bundle)'
    );
  });
});
