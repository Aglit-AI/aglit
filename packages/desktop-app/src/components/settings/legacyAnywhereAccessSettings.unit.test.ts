import fs from 'node:fs';
import path from 'node:path';

const packageRoot = process.cwd().endsWith(path.join('packages', 'desktop-app'))
  ? process.cwd()
  : path.resolve(process.cwd(), 'packages/desktop-app');

const readSource = (relativePath: string): string =>
  fs.readFileSync(path.resolve(packageRoot, relativePath), 'utf8');

describe('legacy Anywhere Access settings cleanup', () => {
  it('does not expose the retired desktop-only settings page or launcher item', () => {
    const settingsDialogSource = readSource('src/components/settings/SettingsDialog.tsx');
    const sidebarSource = readSource('src/components/Sidebar.tsx');
    const settingsStoreSource = readSource('src/stores/settingsStore.ts');

    expect(settingsDialogSource).not.toContain("id: 'anywhere-access'");
    expect(settingsDialogSource).not.toContain("case 'account-anywhere-access'");
    expect(sidebarSource).not.toContain("key: 'anywhere-access'");
    expect(settingsStoreSource).not.toContain("| 'anywhere-access'");
  });
});
