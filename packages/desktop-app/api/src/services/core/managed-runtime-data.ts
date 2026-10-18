import * as fs from 'node:fs';
import * as path from 'node:path';
import { createPublicKey } from 'node:crypto';
import { PathManager } from '../../utils/path-manager';

type Registry = typeof import('../../../../../pipeline-app/data/managed-device-registry.json');
type Workspaces = typeof import('../../../../../pipeline-app/data/generated-enterprise-workspaces.json');
type Catalog = typeof import('../../../../../pipeline-app/data/registered-device-catalog.json');

/** Private setup data is installed by Pipeline, never shipped in the application code. */
function loadManagedRuntimeData(): { registry: Registry; workspaces: Workspaces; catalog: Catalog } {
  const empty = { registry: [], workspaces: { companies: [], workspaces: [], workspaceIdByVanityToken: {} }, catalog: { devices: [], runtimeRegistrations: [] } };
  try {
    const root = PathManager.getUserDataPath();
    const file = path.join(root, 'managed-device-data.json');
    const stat = fs.lstatSync(file);
    if (!stat.isFile() || stat.isSymbolicLink() || stat.size > 128000 ||
        process.platform !== 'win32' && ((stat.mode & 0o077) !== 0 || stat.uid !== process.getuid?.())) return empty as unknown as ReturnType<typeof loadManagedRuntimeData>;
    const data = JSON.parse(fs.readFileSync(file, 'utf8'));
    if (data.version !== 1 || !/^[a-f0-9]{16}$/.test(data.deviceId) || !Array.isArray(data.registry) || data.registry.length > 50 ||
        !Array.isArray(data.workspaces?.workspaces) || !data.catalog || !Array.isArray(data.catalog.devices)) return empty as unknown as ReturnType<typeof loadManagedRuntimeData>;
    const own = data.registry.filter((entry: {deviceId?: string}) => entry.deviceId === data.deviceId);
    if (own.length !== 1 || !own[0].deviceIdentity?.publicKey) return empty as unknown as ReturnType<typeof loadManagedRuntimeData>;
    const actual = createPublicKey(fs.readFileSync(path.join(root, 'app-rsa-key.pem'))).export({ type: 'spki', format: 'der' });
    const expected = createPublicKey(own[0].deviceIdentity.publicKey).export({ type: 'spki', format: 'der' });
    if (!actual.equals(expected)) return empty as unknown as ReturnType<typeof loadManagedRuntimeData>;
    return data;
  } catch { return empty as unknown as ReturnType<typeof loadManagedRuntimeData>; }
}
const data = loadManagedRuntimeData();
export const managedRuntimeRegistry = data.registry;
export const managedRuntimeWorkspaces = data.workspaces;
export const managedRuntimeCatalog = data.catalog;
