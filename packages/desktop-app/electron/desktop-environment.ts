import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { createHash } from 'node:crypto';
const {descriptor,validate,runtimePorts,accountEnvironment}=require('../shared/desktop-environment.cjs');
type DesktopEnvironment={environment:'dev'|'staging';apiPort:number;appId:string;productName:string;profileName:string;scheme:string;appOrigin:string};
// Read-only adoption of the canonical enrollment; never mint or move an identity.
function isOriginalEnvironmentProfile(profile: string, identity: DesktopEnvironment): boolean {
 try {
  const base = process.platform === 'darwin' ? path.join(os.homedir(), 'Library/Application Support')
   : process.platform === 'win32' ? process.env.APPDATA || path.join(os.homedir(), 'AppData/Roaming')
   : path.join(os.homedir(), '.config');
  const directory = path.join(base, 'Aglit Computer Use', 'native-devices');
  if (fs.realpathSync(directory) !== directory || fs.lstatSync(directory).isSymbolicLink()) return false;
  const file = path.join(directory, createHash('sha256').update(identity.appOrigin).digest('hex') + '.json');
  if (fs.lstatSync(file).isSymbolicLink() || fs.realpathSync(file) !== file) return false;
  const fd = fs.openSync(file, fs.constants.O_RDONLY | (fs.constants.O_NOFOLLOW || 0));
  try {
   const stat = fs.fstatSync(fd);
   if (!stat.isFile() || stat.nlink !== 1 || stat.size > 16384 ||
    process.platform !== 'win32' && (stat.uid !== process.getuid?.() || stat.mode & 0o077)) return false;
   const value = JSON.parse(fs.readFileSync(fd, 'utf8'));
   return Object.keys(value).sort().join(',') === 'deviceId,kind,origin,profile' &&
    value.kind === 'aglit-native-computer-v1' && value.origin === identity.appOrigin &&
    value.profile === fs.realpathSync(profile) &&
    typeof value.deviceId === 'string' && /^[A-Za-z0-9][A-Za-z0-9._-]{0,199}$/.test(value.deviceId);
  } finally { fs.closeSync(fd); }
 } catch { return false; }
}
let selected:DesktopEnvironment|null=null;
const packaged = Boolean(process.versions.electron && !process.defaultApp);
if(packaged){
 const packageRoot=path.join(process.resourcesPath,fs.existsSync(path.join(process.resourcesPath,'app.asar'))?'app.asar':'app');
 const metadata=JSON.parse(fs.readFileSync(path.join(packageRoot,'package.json'),'utf8'));
 if(metadata.aglitDesktopEnvironment)selected=validate(metadata.aglitDesktopEnvironment);
 if(process.env.AGLIT_DESKTOP_ENVIRONMENT&&!selected)throw Error('Packaged environment descriptor required');
}else if(process.env.AGLIT_DESKTOP_ENVIRONMENT){
 if(process.env.AGLIT_DESKTOP_ENVIRONMENT!=='dev')throw Error('Staging requires a built Desktop package');
 selected=descriptor('dev');
}
if(selected){
 if (packaged && (process.env.NODE_ENV === 'development' ||
  ['AGLIT_DEV_SOURCE_ROOT', 'AGLIT_DEV_COMPUTER_USE_ROOT', 'AGLIT_DEV_USER_DATA_PATH', 'AGLIT_DEV_ELECTRON_USER_DATA_PATH'].some(key => Boolean(process.env[key]))))
  throw Error('Scoped Desktop package requires its bundled runtime and original profile.');
 const supervised = process.env.AGLIT_SUPERVISED_GENERATION === '1';
 const sharedOverride = process.env.AGLIT_USER_DATA_PATH;
 const electronOverride = process.env.AGLIT_ELECTRON_USER_DATA_PATH;
 const appData = process.platform === 'darwin' ? path.join(os.homedir(), 'Library/Application Support')
  : process.platform === 'win32' ? process.env.APPDATA || path.join(os.homedir(), 'AppData/Roaming')
  : process.env.XDG_CONFIG_HOME || path.join(os.homedir(), '.config');
 const profile = sharedOverride || electronOverride || path.join(appData, selected.profileName);
 if (!path.isAbsolute(profile) || path.basename(profile) !== selected.profileName && !isOriginalEnvironmentProfile(profile, selected))
  throw Error('Environment-specific Desktop profile required');
 if (electronOverride && path.resolve(electronOverride) !== path.resolve(profile)) {
  const relative = path.relative(profile, electronOverride);
  if (!supervised || !relative || path.isAbsolute(relative) || relative === '..' || relative.startsWith('..' + path.sep))
   throw Error('Desktop Chromium profile must remain inside its environment storage root.');
 }
 // A new default directory must not silently create a second native device for
 // an origin already enrolled by the original source/installed profile.
 const nativeRecord = path.join(appData, 'Aglit Computer Use', 'native-devices',
  createHash('sha256').update(selected.appOrigin).digest('hex') + '.json');
 if (packaged && fs.existsSync(nativeRecord) && !isOriginalEnvironmentProfile(profile, selected))
  throw Error('Original enrolled Desktop environment profile required');
 const scopedPorts = runtimePorts(selected.environment);
 // Native supervisors allocate private generation ports behind the stable scoped listeners.
 // Preserve their child settings; this does not grant transport or account authorization.
 if (supervised) for (const key of Object.keys(scopedPorts)) {
  if (process.env[key]) scopedPorts[key] = process.env[key];
 }
 if(process.env.AGLIT_DESKTOP_ENVIRONMENT&&process.env.AGLIT_DESKTOP_ENVIRONMENT!==selected.environment)throw Error('Desktop environment mismatch');
 for(const [key,value] of Object.entries({...scopedPorts,...accountEnvironment(selected.environment),AGLIT_DESKTOP_ENVIRONMENT:selected.environment,AGLIT_RUNTIME_CHANNEL:selected.environment,ELECTRON_APP_ID:selected.appId,AGLIT_APP_SCHEME:selected.scheme,AGLIT_DEV_APP_SCHEME:selected.scheme,AGLIT_SDK_XPC_SERVICE_NAME:selected.appId+'.sdk.broker',AGLIT_SDK_ALLOWED_PARENT_IDS:selected.appId,AGLIT_SDK_ALLOWED_TEAM_ID:'JXF6MR68Q8',AGLIT_PUBLIC_API_URL:selected.appOrigin+'/api',AGLIT_PUBLIC_API_BASE_URL:selected.appOrigin+'/api',PUBLIC_API_URL:selected.appOrigin+'/api',AGLIT_REMOTE_APP_HOST:new URL(selected.appOrigin).hostname,AGLIT_REMOTE_MANAGEMENT_URL:selected.appOrigin+'/api'})){
  if(process.env[key]&&process.env[key]!==value)throw Error('Conflicting Desktop environment '+key);
  process.env[key]=String(value);
  if (Object.hasOwn(scopedPorts, key)) {
   const bundledKey = key + '_BUNDLED';
   if (!supervised && process.env[bundledKey] && process.env[bundledKey] !== value) throw Error('Conflicting Desktop environment ' + bundledKey);
   process.env[bundledKey] = String(value);
  }
 }
 if (packaged) {
  const chromiumProfile = electronOverride || profile;
  for (const directory of new Set([profile, chromiumProfile])) {
   if (fs.existsSync(directory) && fs.realpathSync(directory) !== path.resolve(directory))
    throw Error('Canonical environment profile directory required.');
   fs.mkdirSync(directory, { recursive: true, mode: 0o700 });
  }
  process.env.AGLIT_USER_DATA_PATH = profile;
  process.env.AGLIT_ELECTRON_USER_DATA_PATH = chromiumProfile;
 }
}
export const desktopEnvironment=selected;
