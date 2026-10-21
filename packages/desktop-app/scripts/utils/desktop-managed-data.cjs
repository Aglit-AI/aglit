'use strict';

const path = require('node:path');

// Shared desktop API/Electron boundary: keep executable invitation/catalog logic,
// but take managed data only from the existing identity-bound runtime profile.
function desktopManagedDataPlugin(packageDir) {
  const srcDir = path.join(packageDir, 'api/src');
  const sharedWorkerRoot = path.resolve(packageDir, '../public-api/src/worker');
  return { name: 'private-managed-data', setup(build) {
    const publicPipeline = require('./desktop-public-pipeline.cjs').publicPipelineModules(packageDir);
    build.onLoad({ filter: /(?:legacy-pipeline-custody|legacy-pipeline-remote-evidence|original-agle-launch-context|original-windows-launch-context|pipeline-original-host-capacity)\.cjs$/ }, args => {
      const contents = publicPipeline.get(path.resolve(args.path));
      return contents === undefined ? undefined : { contents, loader: 'js', resolveDir: path.dirname(args.path) };
    });
    const names = { 'managed-device-registry.json': 'managedRuntimeRegistry',
      'generated-enterprise-workspaces.json': 'managedRuntimeWorkspaces',
      'registered-device-catalog.json': 'managedRuntimeCatalog' };
    // The server's fixed deployment catalog is private. Desktop builds use
    // only the identity-bound runtime profile, whose default collections are empty.
    build.onLoad({ filter: /team-access-catalog\.ts$/ }, args => {
      if (path.resolve(args.path) !== path.join(sharedWorkerRoot, 'team-access-catalog.ts')) {
        throw new Error('Unexpected desktop team catalog source');
      }
      const loader = path.join(srcDir, 'services/core/managed-runtime-data.ts');
      const shared = path.join(sharedWorkerRoot, 'team-access-catalog-shared.ts');
      return { contents: `
        import { buildTeamAccessCatalog } from ${JSON.stringify(shared)};
        import { managedRuntimeRegistry, managedRuntimeWorkspaces } from ${JSON.stringify(loader)};
        export const TEAM_ACCESS_CATALOG = buildTeamAccessCatalog(
          managedRuntimeWorkspaces.workspaces.map(workspace => ({
            companyId: workspace.companyId, workspaceId: workspace.workspaceId,
            name: workspace.displayName, teams: workspace.employeeTeams ?? []
          })), managedRuntimeRegistry);
        export const teamDefinition = id => TEAM_ACCESS_CATALOG.find(team => team.teamId === id);
        export const teamForDevice = id => TEAM_ACCESS_CATALOG.find(team => team.deviceIds.includes(id));
      `, loader: 'js', resolveDir: srcDir };
    });
    // Resolve private JSON into a virtual module before filesystem loading.
    // The old onLoad filter matched pipeline/data, not pipeline-app/data.
    const privateDataRoot = path.resolve(packageDir, '../pipeline-app/data');
    build.onResolve({ filter: /\.json$/ }, args => {
      const resolved = path.resolve(args.resolveDir, args.path);
      if (!resolved.startsWith(privateDataRoot + path.sep)) return undefined;
      if (path.dirname(resolved) !== privateDataRoot || !names[path.basename(resolved)]) {
        throw new Error('Unknown private Pipeline data import');
      }
      return { path: resolved, namespace: 'private-managed-data' };
    });
    build.onLoad({ filter: /.*/, namespace: 'private-managed-data' }, args => {
      const exported = names[path.basename(args.path)];
      if (!exported) throw new Error('Unknown private Pipeline data import');
      const loader = path.join(srcDir, 'services/core/managed-runtime-data.ts');
      return { contents: 'export { ' + exported + ' as default } from ' + JSON.stringify(loader), loader: 'js', resolveDir: srcDir };
    });
  } };
}

function assertNoPrivateManagedData(metafile) {
  for (const file of Object.keys(metafile.inputs)) {
    const normalized = file.split(path.sep).join('/');
    if (normalized.includes('/pipeline-app/workspaces/') ||
        normalized.includes('/pipeline-app/data/') && !file.startsWith('private-managed-data:')) {
      throw new Error('Private workspace data entered the desktop runtime closure');
    }
  }
}

module.exports = { desktopManagedDataPlugin, assertNoPrivateManagedData };
