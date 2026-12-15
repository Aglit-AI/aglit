import { readFile } from 'node:fs/promises';
import { homedir, hostname } from 'node:os';
import { join } from 'node:path';
import { getPublicApiBaseUrl } from '../../config/remote-config';
import { computerIdPattern } from './model';

function desktopEnvironment() {
  try {
    switch (new URL(getPublicApiBaseUrl()).origin) {
      case 'https://dev.aglit.ai': return 'Dev';
      case 'https://staging.aglit.ai': return 'Staging';
      case 'https://console.aglit.ai':
      case 'https://aglit.ai': return 'Production';
    }
  } catch { /* A custom or unavailable account server is not evidence of Production. */ }
  return 'Unknown';
}

// Only the release Host's current enrollment identifies its Production guest.
// Development Profiles, backups and orphan disks are not registrations.
// This is display metadata, never an assignment or a Desktop control target.
export async function hostInventory(hostDeviceId?: string) {
  const host = { hostName: hostname(), hostEnvironment: desktopEnvironment() };
  const empty = { ...host, guests: [] };
  if (process.platform !== 'darwin') return empty;
  const root = join(homedir(), 'Library/Containers/ai.aglit.mobile/Data/Library/Application Support/Aglit Customer Host');
  try {
    const record = JSON.parse(await readFile(join(root, 'controller-setup-v1/customer-mac-store-guest-v1.json'), 'utf8'));
    const guest = record.current;
    const id = guest?.nativeVmId;
    if (guest?.kind !== 'customer-mac-store-guest-v2' || guest.state !== 'enrolled' ||
        typeof id !== 'string' || !computerIdPattern.test(id) || guest.vmId !== 'aglit-' + id ||
        record['native-enrollment']?.nativeVmId !== id) return empty;
    const config = JSON.parse(await readFile(join(root, 'store-native-vms', id, 'configuration.json'), 'utf8'));
    if (config.vmId !== id) return empty;
    // Only advertise the demo shortcut if its pinned host alias names this VM.
    const demo = await readFile(join(homedir(), '.aglit-ai/demo-simulator/android-demo-guest.sshconfig'), 'utf8')
      .catch(() => '');
    const matchesDemo = demo.split(/^\s*Host\s+/mi).some(block =>
      /^aglit-demo-guest\s*$/im.test(block) &&
      block.split(/\r?\n/).some(line => line.trim().split(/\s+/).join(' ') === 'HostKeyAlias aglit-guest-' + guest.vmId));
    return { ...host, guests: [{
      ...(hostDeviceId ? { hostDeviceId } : {}),
      ...(matchesDemo ? { sshAlias: 'demo',
        ...(hostDeviceId ? { access: 'vm ssh demo --device ' + hostDeviceId } : {}) } : {}),
      id, kind: 'vm', platform: 'darwin', os: 'macos', name: 'macOS guest',
      environment: 'Production', managedBy: 'Aglit Host', discoveryOnly: true,
      state: { status: 'enrolled' }, ...host,
    }] };
  } catch {
    // An absent or unreadable Store installation must not hide Desktop devices.
    return empty;
  }
}
