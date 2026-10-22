// Unpackaged development uses the same live Windows owner/DACL checks as installed Host.
// Application Control can reject generated unsigned executables; do not require one.
import {windowsProfileAcl} from '../electron/customer-windows-profile-acl';
export {windowsProfileAcl};
export async function configureDevelopmentWindowsAcl(profile:string){
 if(process.platform!=='win32'||process.env.NODE_ENV!=='development'||!windowsProfileAcl(profile,false))throw Error('Original private development profile required');
}
