#!/usr/bin/env node
'use strict';
const {spawn}=require('node:child_process');
const path=require('node:path');
const publicOrigin=process.env.AGLIT_APP_ORIGIN;
const child=spawn(process.execPath,[path.join(__dirname,'runtime.cjs'),...process.argv.slice(2)],{
 env:{PATH:process.env.PATH||'/usr/bin:/bin',LANG:'en_US.UTF-8',TZ:'UTC',NO_COLOR:'1',
  ...(publicOrigin===undefined?{}:{AGLIT_APP_ORIGIN:publicOrigin})},
 stdio:['inherit','inherit','inherit','ipc'],detached:process.platform!=='win32',windowsHide:true,
});
let stopping=false;
for(const signal of ['SIGINT','SIGTERM'])process.on(signal,()=>{if(stopping)return;stopping=true;if(child.connected)child.send({kind:'aglit-server-stop-v1'});else child.kill(signal);});
child.on('error',()=>{console.error('server_start_failed');process.exitCode=1;});
child.on('exit',code=>{process.exitCode=stopping?0:(code??1);});
