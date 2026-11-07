'use strict';
const identities=Object.freeze({
 dev:Object.freeze({version:2,apiPort:59417,environment:'dev',appId:'ai.aglit.desktop.dev',productName:'Aglit Computer Use (Dev)',profileName:'Aglit AI (Dev)',scheme:'aglit-ai-dev',appOrigin:'https://dev.aglit.ai',webauthnHost:'com.aglit.desktop_webauthn.dev',browserHost:'ai.aglit.browser_use.dev'}),
 staging:Object.freeze({version:2,apiPort:59517,environment:'staging',appId:'ai.aglit.desktop.staging',productName:'Aglit Computer Use (Staging)',profileName:'Aglit AI (Staging)',scheme:'aglit-ai-staging',appOrigin:'https://staging.aglit.ai',webauthnHost:'com.aglit.desktop_webauthn.staging',browserHost:'ai.aglit.browser_use.staging'})
});
function descriptor(environment){if(!Object.hasOwn(identities,environment))throw Error('Explicit dev or staging desktop environment required');return identities[environment];}
function validate(value){const expected=descriptor(value?.environment);if(!value||Object.keys(value).length!==Object.keys(expected).length||Object.keys(expected).some(k=>value[k]!==expected[k]))throw Error('Exact desktop environment descriptor required');return expected;}
function runtimePorts(environment) {
 const {apiPort}=descriptor(environment);
 return {SERVER_PORT:String(apiPort),REMOTE_ACCESS_SERVER_PORT:String(apiPort+1),
  AGLIT_LOCAL_REMOTE_ACCESS_ORIGIN:'http://127.0.0.1:'+(apiPort+1),VITE_REMOTE_ACCESS_SERVER_PORT:String(apiPort+1),
  REMOTE_CHAT_PORT:String(apiPort+2),REMOTE_WEBHOOK_PORT:String(apiPort+3),ELECTRON_BRIDGE_PORT:String(apiPort+4),
  VITE_API_PORT:String(apiPort),VITE_API_BASE_URL:'http://127.0.0.1:'+apiPort,
  VITE_WEB_APP_PORT:String(apiPort+10),VITE_DESKTOP_APP_PORT:String(apiPort+10)};
}
// Public registered client IDs only. Secrets remain on the account server.
const googleClients=Object.freeze({"dev":{"login":"457287340016-ntr8frigtmufmc7ha60f485njqfrp2qk.apps.googleusercontent.com","tools":"457287340016-0a5efel5gcvvn41d1fkmlg5a7dl145h5.apps.googleusercontent.com"},"staging":{"login":"457287340016-9aolb5eik3mjbcj4iep9b2ipcrks5jgt.apps.googleusercontent.com","tools":"457287340016-ohgkc3rqjfmgcjhq5r6agv94n8nekvj1.apps.googleusercontent.com"}});
function accountEnvironment(environment) {
 descriptor(environment);
 const {login,tools}=googleClients[environment];
 return {GOOGLE_LOGIN_CLIENT_ID:login,GOOGLE_WEB_CLIENT_ID:tools,GOOGLE_CLIENT_ID:tools};
}
function rendererEnvironment(environment) {
 const identity=descriptor(environment);
 return {...runtimePorts(environment),VITE_APP_HOST:new URL(identity.appOrigin).hostname,
  VITE_PUBLIC_DOMAIN:new URL(identity.appOrigin).hostname,VITE_PUBLIC_API_URL:identity.appOrigin+'/api',
  VITE_PUBLIC_API_BASE_URL:identity.appOrigin+'/api',VITE_APP_ORIGIN:identity.appOrigin,VITE_APP_SCHEME:identity.scheme,VITE_GOOGLE_WEB_CLIENT_ID:accountEnvironment(environment).GOOGLE_LOGIN_CLIENT_ID};
}
function macPublisherRequirement(environment) {
 const appId=environment?descriptor(environment).appId:'ai.aglit.desktop';
 return '=identifier "'+appId+'" and anchor apple generic and certificate leaf[subject.OU] = "8DVJD3J343"';
}
// Package metadata is the scope authority; an environment variable alone is not.
function packagedDescriptor() {
 if (!process.versions.electron || process.defaultApp || process.type !== 'browser' || !process.resourcesPath) return null;
 const fs=require('node:fs'),path=require('node:path');
 const root=path.join(process.resourcesPath,fs.existsSync(path.join(process.resourcesPath,'app.asar'))?'app.asar':'app');
 const metadata=JSON.parse(fs.readFileSync(path.join(root,'package.json'),'utf8'));
 if (!metadata.aglitDesktopEnvironment) return null;
 const identity=validate(metadata.aglitDesktopEnvironment);
 if (!require('electron').app.isPackaged || process.env.AGLIT_DESKTOP_ENVIRONMENT !== identity.environment)
  throw Error('Initialized packaged Desktop environment required');
 return identity;
}
module.exports={descriptor,validate,runtimePorts,accountEnvironment,rendererEnvironment,macPublisherRequirement,packagedDescriptor};
