import {app} from 'electron';
import fs from 'node:fs';
import path from 'node:path';
import {hostDevelopmentRoot} from './profile';
import {isPrivateCustomerProfile} from '../electron/customer-host-package';
import {parseCustomerWindowsDevelopmentGuestBaseline} from '../../host-setup-shared/src/contracts/customer-windows-guest-baseline-contract';
import type {CustomerWindowsDevelopmentApplication} from '../electron/customer-windows-guest-runtime';

/** Fixed private development software cache. No caller chooses an archive or a release URL. */
export function developmentWindowsApplication(assertOwner:()=>void):CustomerWindowsDevelopmentApplication|undefined {
 const root=path.join(hostDevelopmentRoot(),'development-application-v1');
 if(!fs.existsSync(root))return;
 return ()=>{
  assertOwner();
  if(app.isPackaged||process.env.NODE_ENV!=='development'||!isPrivateCustomerProfile(root))throw Error('Original private development application required');
  const file=path.join(root,'baseline.json'),fd=fs.openSync(file,fs.constants.O_RDONLY|fs.constants.O_NOFOLLOW);
  const stamp=(s:fs.Stats)=>[s.dev,s.ino,s.nlink,s.size,s.mtimeMs,s.ctimeMs].join(':');
  try {const before=fs.fstatSync(fd);
   if(!before.isFile()||before.nlink!==1||before.size<1||before.size>3*1024**2||fs.realpathSync(file)!==file||fs.lstatSync(file).isSymbolicLink())throw Error('Immutable development descriptor required');
   const baseline=parseCustomerWindowsDevelopmentGuestBaseline(JSON.parse(fs.readFileSync(fd,'utf8')));
   if(stamp(before)!==stamp(fs.fstatSync(fd))||stamp(before)!==stamp(fs.lstatSync(file)))throw Error('Development descriptor changed');
   return Object.freeze({baseline,archivePath:path.join(root,'application.zip')});
  }finally{fs.closeSync(fd);}
 };
}
