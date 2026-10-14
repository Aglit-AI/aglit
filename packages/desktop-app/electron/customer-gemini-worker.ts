/** Fixed native worker program. Runs the bundled SDK's auth/content APIs only,
 * never initializes Gemini's agent, tools, settings, hooks or interactive CLI. */
export const customerGeminiWorkerSource = String.raw`
const fs=require('fs'),path=require('path');
console.log=console.warn=console.error=console.debug=()=>{};
let input='';
 process.stdin.on('data',b=>{input+=b;if(input.length>8388608)process.exit(1)});
process.stdin.on('end',async()=>{
 let client,original;
 try{
  const data=JSON.parse(input);
  original=JSON.parse(fs.readFileSync(path.join(process.env.HOME,'.gemini/oauth_creds.json'),'utf8'));
  if(!core||typeof core.getOauthClient!=='function'||typeof core.CodeAssistServer!=='function')throw Error();
  const config={getProxy:()=>undefined,isBrowserLaunchSuppressed:()=>true,isInteractive:()=>false,getAcpMode:()=>false,getValidationHandler:()=>undefined};
  client=await core.getOauthClient(core.AuthType.LOGIN_WITH_GOOGLE,config);
  const server=new core.CodeAssistServer(client);
  const state=await server.loadCodeAssist({metadata:{ideType:'IDE_UNSPECIFIED',platform:'PLATFORM_UNSPECIFIED',pluginType:'GEMINI'}});
  // Reuse an already enrolled CLI account. Never silently onboard a Cloud project,
  // enable billing, use ADC or substitute an API key.
  const project=state.cloudaicompanionProject;
  if(!state.currentTier||typeof project!=='string'||!/^[A-Za-z0-9._:-]{1,128}$/.test(project))throw Error();
  const content=new core.CodeAssistServer(client,project,{},data.sessionId);
  const response=await content.generateContent(data.request,data.promptId,'user');
  const output=JSON.stringify(response);
  if(output.length>4194304)throw Error();
  const file=path.join(process.env.HOME,'result.json');
  fs.writeFileSync(file,output,{mode:384,flag:'wx'});
  process.exitCode=0;
 }catch{process.exitCode=1}
 finally{
  // Retain a completed token refresh even if inference later fails. This private
  // file is consumed by native custody only, never stdout or renderer IPC.
  if(client){try{
   const refreshed={...original,...client.credentials,refresh_token:client.credentials.refresh_token??original.refresh_token};
   fs.writeFileSync(path.join(process.env.HOME,'refreshed.json'),JSON.stringify(refreshed),{mode:384,flag:'wx'});
  }catch{process.exitCode=1}}
 }
});
`;
