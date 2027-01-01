import { Menu, nativeImage, type MenuItemConstructorOptions, type Tray } from 'electron';

type TrayEnvironment = 'dev' | 'staging' | null;

export type ComputerUseTrayState = {
  email?: string;
  anywhereAccessEnabled: boolean | undefined;
  projectSyncEnabled: boolean;
  consoleAvailable: boolean;
  setupIncomplete: boolean;
  stagedUpdateVersion?: string;
};

type Routes = { direct: number; relay: number };
export type TrayConnections = {
  files: Routes;
  desktop: Routes & { negotiating: number; unknown: number; available: boolean };
};

function routeText({ direct, relay }: Routes) {
  return [direct && `${direct} direct`, relay && `${relay} relay`].filter(Boolean).join(' · ');
}

function connectionMenu(routes: TrayConnections, openSettings: () => void) {
  const { files, desktop } = routes;
  const direct = files.direct + desktop.direct;
  const relay = files.relay + desktop.relay;
  const title = direct && relay ? `${relay} on relay` : relay ? 'Relay' : direct ? 'Direct'
    : desktop.negotiating ? 'Connecting' : desktop.unknown ? 'Unknown' : '';
  const media = [
    routeText(desktop), desktop.negotiating && `${desktop.negotiating} connecting`,
    desktop.unknown && `${desktop.unknown} unknown`,
  ].filter(Boolean).join(' · ') || (desktop.available ? 'Idle' : 'Unavailable');
  const status = [`Projects & SSH — ${routeText(files) || 'Idle'}`, `Remote desktop — ${media}`];
  const tips = relay ? [
    'Direct connections can reduce lag and speed up transfers.',
    'Use the same private Wi-Fi or Ethernet network.',
    'Allow Local Network access for Aglit on both Macs.',
    ...(files.relay ? ['Finish transfers before reconnecting projects or SSH.'] : []),
    ...(desktop.relay ? ['Reconnect the desktop viewer to retry direct.'] : []),
  ] : direct ? [
    'Direct connections already skip the relay.',
    'For faster transfers, try Ethernet or move closer to the Wi-Fi router.',
  ] : [
    'Use the same private network for a direct connection.',
    'Check Local Network access on both Macs if a connection fails.',
  ];
  const item: MenuItemConstructorOptions = {
    label: relay ? 'How to connect directly' : 'Connections & speed tips',
    submenu: [
      ...status.map(label => ({ label, enabled: false })),
      { type: 'separator' },
      ...tips.map(label => ({ label, enabled: false })),
      ...(!relay ? [{ label: 'Open Local Network Settings…', click: openSettings }] : []),
    ],
  };
  const summary = routeText({ direct, relay });
  const details = ' — ' + status.join(' · ') + (relay ? '\nOpen the menu for a faster direct connection.' : '');
  return { title, item, details, relay, summary };
}

type TrayActions = {
  connections?: TrayConnections;
  openLocalNetworkSettings(): void;
  openConsole(): void;
  finishSetup(): void;
  setLocalPreference(setting: 'remote-control' | 'project-sync', enabled: boolean): void;
  restartForUpdate(): void;
  quit(): void;
};

function accessIndicator(enabled: boolean) {
  const width = 48;
  const height = 28;
  const pixels = Buffer.alloc(width * height * 4);
  const track = enabled ? [72, 131, 22] : [126, 117, 112];
  for (let row = 0; row < height; row++) {
    for (let column = 0; column < width; column++) {
      const centerY = row + 0.5 - height / 2;
      const centerX = column + 0.5;
      const edge = Math.hypot(centerX - Math.max(14, Math.min(34, centerX)), centerY);
      const alpha = Math.max(0, Math.min(1, 14.5 - edge));
      const knob = Math.max(0, Math.min(1, 9.5 - Math.hypot(centerX - (enabled ? 34 : 14), centerY)));
      const offset = (row * width + column) * 4;
      track.forEach((channel, index) => { pixels[offset + index] = Math.round(alpha * (channel + (255 - channel) * knob)); });
      pixels[offset + 3] = Math.round(alpha * 255);
    }
  }
  return nativeImage.createFromBitmap(pixels, { width, height, scaleFactor: 2 });
}

export function setDesktopTrayIdentity(tray: Tray, environment: TrayEnvironment, details = '', route = ''): void {
  const label = environment === 'staging' ? 'STAGING' : environment === 'dev' ? 'DEV' : '';
  const scope = environment === 'staging' ? ' (STAGING)' : environment === 'dev' ? ' (Dev)' : '';
  tray.setToolTip('Aglit Computer Use' + scope + details);
  if (process.platform === 'darwin') tray.setTitle([label, route].filter(Boolean).join(' · '));
}

// Use a distinct silhouette even when Windows or macOS renders the tray at 16px.
export function trayWarningIcon() {
  const size = 32;
  const pixels = Buffer.alloc(size * size * 4);
  for (let y = 2; y < 30; y++) {
    for (let x = 0; x < size; x++) {
      const distance = Math.abs(x - 15.5);
      if (distance > y / 2) continue;
      const mark = distance < 2 && ((y >= 11 && y <= 20) || (y >= 23 && y <= 26));
      pixels.writeUInt32LE(mark ? 0xff181818 : 0xffffbd24, (y * size + x) * 4);
    }
  }
  return nativeImage.createFromBitmap(pixels, { width: size, height: size, scaleFactor: process.platform === 'darwin' ? 2 : 1 });
}

export function needsComputerUseSetup(state?: ComputerUseTrayState): boolean {
  return !state?.email || state.setupIncomplete;
}

export function configureComputerUseTray(
  tray: Tray,
  environment: TrayEnvironment,
  actions: TrayActions,
  state?: ComputerUseTrayState,
  changingAccess = false,
): void {
  const connection = actions.connections && connectionMenu(actions.connections, actions.openLocalNetworkSettings);
  setDesktopTrayIdentity(tray, environment, connection?.details, connection?.title);
  // Signed-out setup defaults to requesting approval. Only the preference is checked.
  const accessPreferred = state?.anywhereAccessEnabled ?? Boolean(state && !state.email);
  const accessIcon = accessIndicator(accessPreferred);
  const items: MenuItemConstructorOptions[] = [];
  if (process.platform === 'win32' && environment === 'staging') {
    items.push({ label: 'STAGING', enabled: false }, { type: 'separator' });
  }
  if (connection?.relay) {
    items.push(
      { label: connection.summary, enabled: false },
      connection.item,
      { label: 'Check Local Network Access…', click: actions.openLocalNetworkSettings },
      { type: 'separator' },
    );
  }
  items.push(
    { label: 'Console', enabled: state?.consoleAvailable === true && !changingAccess, click: actions.openConsole },
    { label: 'Enable Remote Control', type: 'checkbox', checked: accessPreferred, icon: accessIcon,
      enabled: (Boolean(state?.email) || accessPreferred) && !changingAccess,
      click: () => actions.setLocalPreference('remote-control', !accessPreferred) },
    { label: 'Enable Project Sync', type: 'checkbox', checked: state?.projectSyncEnabled === true,
      icon: accessIndicator(state?.projectSyncEnabled === true),
      enabled: (Boolean(state?.email) || state?.projectSyncEnabled === true) && !changingAccess,
      click: () => actions.setLocalPreference('project-sync', !state?.projectSyncEnabled) },
    { type: 'separator' },
  );
  if (connection && !connection.relay) items.push(connection.item, { type: 'separator' });
  if (state?.email) items.push({ label: state.email, enabled: false });
  if (needsComputerUseSetup(state)) {
    items.push({ label: 'Setup incomplete — Open CLI…', click: actions.finishSetup });
  }
  items.push({ type: 'separator' });
  if (state?.stagedUpdateVersion) {
    items.push({ label: `Restart to Update (${state.stagedUpdateVersion})`, enabled: !changingAccess, click: actions.restartForUpdate });
  }
  items.push({ label: 'Quit', click: actions.quit });
  tray.setContextMenu(Menu.buildFromTemplate(items));
}
