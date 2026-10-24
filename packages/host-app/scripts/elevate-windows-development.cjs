'use strict';
const fs=require('node:fs'),path=require('node:path'),{randomUUID}=require('node:crypto'),{execFileSync,execFile}=require('node:child_process');

// Hyper-V helpers require the same Windows user with an elevated native token.
// Keep the Microsoft-signed development Electron binary unchanged.
module.exports=async function elevateWindowsDevelopment(output,entry,args){
 if(process.platform!=='win32')return false;
 const powershell=path.join(process.env.SystemRoot||'C:/Windows','System32','WindowsPowerShell','v1.0','powershell.exe');
 const common=['-NoLogo','-NoProfile','-NonInteractive','-WindowStyle','Hidden','-Command'];
 const elevated=execFileSync(powershell,[...common,'$p=New-Object Security.Principal.WindowsPrincipal([Security.Principal.WindowsIdentity]::GetCurrent());if($p.IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)){[Console]::Write("elevated")}else{[Console]::Write("standard")}'],{encoding:'utf8',windowsHide:true,stdio:['ignore','pipe','pipe']}).trim();
 if(elevated==='elevated')return false;
 if(elevated!=='standard')throw Error('Windows administrator access could not be checked');
 const directory=path.join(output,'elevated-'+randomUUID());fs.mkdirSync(directory,{recursive:true,mode:0o700});
 const launcher=path.join(directory,'launch.cjs'),result=path.join(directory,'result.json'),started=path.join(directory,'started.json'),log=path.join(directory,'host.log');
 const program='const fs=require("node:fs"),{spawn}=require("node:child_process");fs.writeFileSync('+JSON.stringify(started)+',JSON.stringify({pid:process.pid}),{flag:"wx"});const log=fs.openSync('+JSON.stringify(log)+',"wx");const child=spawn(process.execPath,'+JSON.stringify([entry,...args])+',{cwd:'+JSON.stringify(process.cwd())+',stdio:["ignore",log,log],windowsHide:true});let done=false;const finish=code=>{if(done)return;done=true;fs.closeSync(log);fs.writeFileSync('+JSON.stringify(result)+',JSON.stringify({exitCode:code}),{flag:"wx"});};child.once("error",()=>finish(1));child.once("exit",code=>finish(code??1));';
 fs.writeFileSync(launcher,program,{flag:'wx',mode:0o600});
 const quote=value=>"'"+value.replace(/'/g,"''")+"'";
 const command='$ErrorActionPreference="Stop";try{$p=Start-Process -FilePath '+quote(process.execPath)+' -ArgumentList '+quote('"'+launcher+'"')+' -WorkingDirectory '+quote(process.cwd())+' -Verb RunAs -WindowStyle Hidden -PassThru;[Console]::Write($p.Id)}catch{$n=$_.Exception.NativeErrorCode;if($null -eq $n -and $_.Exception.InnerException){$n=$_.Exception.InnerException.NativeErrorCode};if($n -is [int]){[Console]::Error.Write("native-error:"+$n)};exit 1}';
 console.log('Windows administrator approval is required for local Hyper-V development. Background Host log: '+log);
 await new Promise((resolve,reject)=>execFile(powershell,[...common,command],{windowsHide:true,timeout:600000},(error,_stdout,stderr)=>{if(!error){resolve();return;}const native=/^native-error:([0-9]{1,6})$/.exec((stderr||'').trim());const reason=error.killed?'timed-out':native?'native-error-'+native[1]:Number.isInteger(error.code)?'launcher-exit-'+error.code:'native-launch-failed';fs.writeFileSync(path.join(directory,'approval-failed.json'),JSON.stringify({reason}),{flag:'wx',mode:0o600});reject(Error('Windows administrator approval was not completed ('+reason+')'));}));
 const startupDeadline=Date.now()+30000;
 while(!fs.existsSync(started)){if(Date.now()>startupDeadline)throw Error('Windows did not start the approved development launcher');await new Promise(resolve=>setTimeout(resolve,250));}
 while(!fs.existsSync(result))await new Promise(resolve=>setTimeout(resolve,500));
 const value=JSON.parse(fs.readFileSync(result,'utf8'));if(!Number.isInteger(value.exitCode)||value.exitCode<0||value.exitCode>255)throw Error('Native development completion unavailable');
 process.exitCode=value.exitCode;
 console.log(fs.readFileSync(log,'utf8'));return true;
};
