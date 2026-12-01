import {configureDevelopmentWindowsAcl} from './windows-profile-acl';
// Substituted ONLY by scripts/dev.cjs's development bundle. The production
// frozen compiler rejects this directory; installed admission is unchanged.
import { app } from 'electron';
import fs from 'node:fs';
import path from 'node:path';
import { isPrivateCustomerProfile } from '../electron/customer-host-package';
import { ensureCustomerWindowsPrivateDirectory } from '../controller-support/customer-windows-guest-custody';
import { customerMiniComputerArgument } from '../../host-setup-shared/src/contracts/customer-mini-computers';
import { customerMiniComputerDeleted, customerMiniComputers } from '../controller-support/customer-mini-computers';
import { hostDevelopmentRoot } from './profile';

let selected: string | undefined;
let original: fs.Stats | undefined;
export async function configureWindowsDevelopment() {
  if (app.isPackaged || app.isReady() || process.platform !== 'win32' || process.env.NODE_ENV !== 'development')
    throw Error('Unpackaged Windows development required');
  const root = hostDevelopmentRoot();
  console.log('Host development: checkout profile selected');
  let id = customerMiniComputerArgument(process.argv);
  const create=process.argv.filter(value=>value==='--new-mini-computer');
  if(create.length>1||create.length&&(id||!process.argv.includes('--background')))throw Error('One new background development computer required');
  if (id && !isPrivateCustomerProfile(root)) throw Error('Original development collection required');
  if (!id) await ensureCustomerWindowsPrivateDirectory(root);
  console.log('Host development: private directory verified');
  await configureDevelopmentWindowsAcl(root);
  // Profile records route source development; the runtime still admits the
  // original native owner and enrollment before connecting or resuming a VM.
  if (!id && !create.length) {
    const existing = customerMiniComputers(root, () => {
      if (app.isPackaged || process.env.NODE_ENV !== 'development') throw Error('Native development selection required');
    }).list().filter(computer => {
      const file = path.join(computer.profile, 'customer-windows-openvmm-v1', 'current.json');
      let stat: fs.Stats;
      try { stat = fs.lstatSync(file); }
      catch (error) { if ((error as NodeJS.ErrnoException).code === 'ENOENT') return false; throw error; }
      if (!stat.isFile() || stat.isSymbolicLink() || stat.nlink !== 1 || stat.size < 1 || stat.size > 16384 ||
          fs.realpathSync.native(file).toLowerCase() !== file.toLowerCase()) throw Error('Original development VM record required');
      return true;
    });
    if (existing.length > 1) throw Error('Multiple existing development computers; select one with --aglit-mini-computer=<UUID>');
    if (existing.length === 1) id = existing[0].id;
    // A deleted checkout root never reopens; continue with the newest live
    // computer created from it instead of looping on the tombstone.
    if (!id && customerMiniComputerDeleted(root)) {
      const live = customerMiniComputers(root, () => {
        if (app.isPackaged || process.env.NODE_ENV !== 'development') throw Error('Native development selection required');
      }).list().filter(computer => computer.id);
      if (live.length > 1) throw Error('Multiple development computers; select one with --aglit-mini-computer=<UUID>');
      if (live.length === 1) id = live[0].id;
    }
  }
  if(create.length)id=(await customerMiniComputers(root,()=>{if(app.isPackaged||process.env.NODE_ENV!=='development')throw Error('Native development allocation required');}).create()).id;
  selected = id ? customerMiniComputers(root, () => {
    if (app.isPackaged || process.env.NODE_ENV !== 'development') throw Error('Unpackaged development owner required');
  }).read(id).profile : root;
  original = fs.lstatSync(selected);
  app.setPath('userData', selected);
  return { root, profile: selected, id };
}

export function isCustomerHostRuntime(): boolean {
  if (app.isPackaged || process.platform !== 'win32' || process.env.NODE_ENV !== 'development' || !selected || !original ||
      app.getPath('userData') !== selected || !isPrivateCustomerProfile(selected)) return false;
  const now = fs.lstatSync(selected);
  return now.dev === original.dev && now.ino === original.ino;
}
