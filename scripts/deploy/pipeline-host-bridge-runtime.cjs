'use strict';
const fs=require('node:fs'),path=require('node:path'),crypto=require('node:crypto');
const quote=value=>"'"+value.replace(/'/g,"'\\''")+"'";
const psQuote=value=>"'"+value.replace(/'/g,"''")+"'";
function hostBridgeCommand({platform,executable,hostSource,script}){
 if(!['mac','win'].includes(platform)||typeof hostSource!=='string'||!/^[a-f0-9]{40}$/.test(hostSource)||typeof script!=='string'||Buffer.byteLength(script)>65536)throw Error('Closed original host probe runtime required');
 const base64=Buffer.from(script).toString('base64'),evalSource='eval(Buffer.from("'+base64+'","base64").toString())';
 if(executable!==undefined){
  if(typeof executable!=='string'||(platform==='mac'?!/^\/[A-Za-z0-9/._ -]+$/.test(executable):!/^[A-Za-z]:\\[^\r\n]*\.exe$/.test(executable)))throw Error('Explicit original physical host Node executable required');
  if(platform==='mac')return quote(executable)+' -e '+quote(evalSource);
  const digest=crypto.createHash('sha256').update(script).digest('hex');
  const bootstrap='$node='+psQuote(executable)+';$expected='+psQuote(digest)+';\n'+fs.readFileSync(path.join(__dirname,'pipeline-host-bridge-runtime-win.ps1'),'utf8');
  const command='powershell.exe -NoLogo -NoProfile -NonInteractive -EncodedCommand '+Buffer.from(bootstrap,'utf16le').toString('base64');
  if(command.length>7900)throw Error('Original Windows probe bootstrap exceeds native command bound');
  return command;
 }
 if(platform!=='mac')throw Error('Original Windows host Node runtime is not configured');
 // Fixed native admission runs before the installed signed executable. Unknown
 // or disabled RunAsNode never falls back to launching the app's GUI entry.
 const bootstrap=fs.readFileSync(path.join(__dirname,'pipeline-host-bridge-runtime-mac.sh'),'utf8');
 return ['/bin/sh','-c',bootstrap,'aglit-host-bridge-probe',hostSource,base64].map(quote).join(' ');
}
function hostBridgeInput({platform,script}){
 if(!['mac','win'].includes(platform)||typeof script!=='string'||Buffer.byteLength(script)>65536)throw Error('Bounded original host probe required');
 return platform==='win'?Buffer.from(script).toString('base64')+'\n':undefined;
}
module.exports={hostBridgeCommand,hostBridgeInput};
