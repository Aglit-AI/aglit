#!/usr/bin/env node
'use strict';
if (process.argv[2] === 'ingress') {
  require('./staging-ingress.cjs').runIngress(process.argv.slice(3));
  return;
}
const {spawn}=require('node:child_process');
const path=require('node:path');
const openOrange=process.argv.slice(3).includes('--open-orange');
const runtimeEnvironment = Object.fromEntries(
 ['AGLIT_APP_ORIGIN','AGLIT_DEVICE_TRANSPORT_PROVIDER','AGLIT_TAILSCALE_DOMAIN',
  ...(openOrange?require('./orange-server.cjs').engineEnvironment:[])]
  .filter(key => process.env[key] !== undefined).map(key => [key,process.env[key]])
);
const child=spawn(process.execPath,[path.join(__dirname,'runtime.cjs'),...process.argv.slice(2)],{
 env:{PATH:process.env.PATH||'/usr/bin:/bin',LANG:'en_US.UTF-8',TZ:'UTC',NO_COLOR:'1',...runtimeEnvironment},
 stdio:['inherit','inherit','inherit','ipc'],detached:process.platform!=='win32',windowsHide:true,
});
let stopping=false;
for(const signal of ['SIGINT','SIGTERM'])process.on(signal,()=>{if(stopping)return;stopping=true;if(child.connected)child.send({kind:'aglit-server-stop-v1'});else child.kill(signal);});
child.on('error',()=>{console.error('server_start_failed');process.exitCode=1;});
child.on('exit',code=>{process.exitCode=stopping?0:(code??1);});
