import path from 'node:path';
import {customerWindowsStoreMode} from './customer-host-package';
import fs from 'node:fs';
import { spawn } from 'node:child_process';
import { app, dialog, Menu, MenuItem } from 'electron';
import { customerMiniComputerSchema } from '../../host-setup-shared/src/contracts/customer-mini-computers';
import { customerMiniComputers, type CustomerMiniComputerProfile } from './customer-mini-computers';

/** Native menu only: there is no renderer-selected path, account or VM name. */
export function customerMiniComputerLauncher(deps: {
  root: string; current?: string; assertOwner(): void;
  /** Fixed development entry/resources supplied by the development main only. */
  developmentArgs?: readonly string[];
}) {
  if (Boolean(deps.developmentArgs) === app.isPackaged) throw Error('Original Host launch mode required');
  const collection = customerMiniComputers(deps.root, deps.assertOwner);
  const open = async (profile: CustomerMiniComputerProfile) => {
    deps.assertOwner();
    if (profile.id) collection.read(profile.id);
    const env: NodeJS.ProcessEnv = {
      NODE_ENV: app.isPackaged ? 'production' : 'development',
      PATH: process.platform === 'win32' ? path.win32.join(process.env.SystemRoot!, 'System32') : '/usr/bin:/bin:/usr/sbin:/sbin',
    };
    for (const name of ['HOME', 'USER', 'LOGNAME', 'TMPDIR', 'SystemRoot', 'COMPUTERNAME', 'ComSpec', 'PATHEXT', 'SystemDrive', 'windir', 'ProgramFiles', 'ProgramFiles(x86)', 'ProgramW6432', 'CommonProgramFiles', 'OS', 'USERPROFILE', 'APPDATA', 'LOCALAPPDATA', 'ProgramData', 'TEMP', 'TMP'])
      if (process.env[name] !== undefined) env[name] = process.env[name];
    const args = [...(deps.developmentArgs ?? []), ...(profile.id ? [customerMiniComputerSchema.flag + profile.id] : [])];
    // A warm generation belongs to its original profile. Start other profiles
    // through the installed launcher so they admit their own generation.
    let executable = process.execPath;
    // Store updates own the installed executable; never reopen an older EXE install.
    if (app.isPackaged && !(process.platform === 'win32' && customerWindowsStoreMode() !== undefined)) {
      const candidates = process.platform === 'win32'
        ? [path.join(process.env.LOCALAPPDATA!, 'Programs', 'Aglit AI', 'Aglit AI.exe')]
        : [path.join(process.env.HOME!, 'Applications', 'Aglit AI.app', 'Contents', 'MacOS', 'Aglit AI'),
          '/Applications/Aglit AI.app/Contents/MacOS/Aglit AI'];
      const installed = candidates.filter(file => fs.existsSync(file));
      if (installed.length !== 1) throw Error('Original installed Host launcher required');
      executable = installed[0];
    }
    await new Promise<void>((resolve, reject) => {
      const child = spawn(executable, args, { env, stdio: 'ignore', detached: true, windowsHide: Boolean(deps.developmentArgs?.includes('--background')) });
      child.once('error', reject);
      child.once('spawn', () => { child.unref(); resolve(); });
    });
  };
  return {collection,open};
}

export function customerMiniComputerMenu(deps:Parameters<typeof customerMiniComputerLauncher>[0]){
  const {collection,open}=customerMiniComputerLauncher(deps);
  const menu=new Menu();
  const failed = () => dialog.showErrorBox('Mini computer unavailable', 'The mini computer could not be opened. Existing computers and their setup data are preserved.');
  const slots: MenuItem[] = [];
  for (let number = 1; number <= customerMiniComputerSchema.maximum; number++) {
    const item = new MenuItem({ label: `Mini computer ${number}`, type: 'checkbox', visible: false,
      click: () => {
        try {
          const profile = collection.list().find(profile => profile.number === number);
          if (!profile) throw Error('Original mini computer no longer available');
          void open(profile).catch(failed);
        } catch { failed(); }
      },
    });
    slots.push(item); menu.append(item);
  }
  menu.append(new MenuItem({ type: 'separator' }));
  const create = new MenuItem({ label: 'New employee…',
    click: () => { void collection.create().then(async profile => { refresh(); await open(profile); }).catch(failed); },
  });
  menu.append(create);
  const refresh = () => {
    const profiles = collection.list();
    for (const [index, item] of slots.entries()) {
      const profile = profiles.find(profile => profile.number === index + 1);
      item.visible = Boolean(profile); item.checked = Boolean(profile && profile.id === deps.current);
    }
    create.enabled = profiles.length < customerMiniComputerSchema.maximum;
  };
  refresh();
  menu.on('menu-will-show', () => { try { refresh(); } catch { failed(); } });
  return menu;
}
