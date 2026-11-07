import fs from 'node:fs';
import path from 'node:path';
const {descriptor,validate}=require('../shared/desktop-environment.cjs');
type DesktopEnvironment={environment:'dev'|'staging';appId:string;productName:string;profileName:string;scheme:string;appOrigin:string};
let selected:DesktopEnvironment|null=null;
if(process.versions.electron&&!process.defaultApp){
 const packageRoot=path.join(process.resourcesPath,fs.existsSync(path.join(process.resourcesPath,'app.asar'))?'app.asar':'app');
 const metadata=JSON.parse(fs.readFileSync(path.join(packageRoot,'package.json'),'utf8'));
 if(metadata.aglitDesktopEnvironment)selected=validate(metadata.aglitDesktopEnvironment);
 if(process.env.AGLIT_DESKTOP_ENVIRONMENT&&!selected)throw Error('Packaged environment descriptor required');
}else if(process.env.AGLIT_DESKTOP_ENVIRONMENT){
 if(process.env.AGLIT_DESKTOP_ENVIRONMENT!=='dev')throw Error('Staging requires a built Desktop package');
 selected=descriptor('dev');
}
if(selected){
 for(const key of ['AGLIT_USER_DATA_PATH','AGLIT_ELECTRON_USER_DATA_PATH']){
  const value=process.env[key];
  if(value&&(!path.isAbsolute(value)||path.basename(value)!==selected.profileName))throw Error('Environment-specific Desktop profile required');
 }
 if(process.env.AGLIT_DESKTOP_ENVIRONMENT&&process.env.AGLIT_DESKTOP_ENVIRONMENT!==selected.environment)throw Error('Desktop environment mismatch');
 for(const [key,value] of Object.entries({AGLIT_DESKTOP_ENVIRONMENT:selected.environment,ELECTRON_APP_ID:selected.appId,AGLIT_APP_SCHEME:selected.scheme,AGLIT_DEV_APP_SCHEME:selected.scheme,AGLIT_SDK_XPC_SERVICE_NAME:selected.appId+'.sdk.broker',AGLIT_PUBLIC_API_URL:selected.appOrigin+'/api',AGLIT_PUBLIC_API_BASE_URL:selected.appOrigin+'/api',PUBLIC_API_URL:selected.appOrigin+'/api',AGLIT_REMOTE_APP_HOST:new URL(selected.appOrigin).hostname,AGLIT_REMOTE_MANAGEMENT_URL:selected.appOrigin+'/api'})){
  if(process.env[key]&&process.env[key]!==value)throw Error('Conflicting Desktop environment '+key);
  process.env[key]=value;
 }
}
export const desktopEnvironment=selected;
