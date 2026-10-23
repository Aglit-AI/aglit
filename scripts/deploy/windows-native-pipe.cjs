'use strict';
/** Shared by customer Host setup and managed Windows bootstrap. Routing only:
 * never reads auth.json, copies credentials, or grants native execution. */
function readWindowsNativePipe(input) {
 const fs=require('node:fs'),path=require('node:path'),os=require('node:os'),crypto=require('node:crypto'),cp=require('node:child_process');
 const fail=()=>{throw Error('Verified vendor native pipe required')};
 if(process.platform!=='win32'||!input||Object.keys(input).sort().join(',')!=='pluginVersion,resources'||typeof input.resources!=='string'||!path.isAbsolute(input.resources)||!/^\d+\.\d+\.\d+$/.test(input.pluginVersion))fail();
 const home=os.userInfo().homedir,same=(a,b)=>a.toLowerCase()===b.toLowerCase();
 if(!same(home,os.homedir()))fail();
 const ps=path.join(process.env.SystemRoot||'','System32/WindowsPowerShell/v1.0/powershell.exe');
 const query=cp.spawnSync(ps,['-NoLogo','-NoProfile','-NonInteractive','-WindowStyle','Hidden','-Command',"$ErrorActionPreference='Stop';$p=@(Get-AppxPackage -Name 'OpenAI.Codex');if($p.Count -ne 1 -or $p[0].Status -ne 'Ok' -or $p[0].SignatureKind -ne 'Store' -or $p[0].Publisher -cne 'CN=50BDFD77-8903-4850-9FFE-6E8522F64D5B'){throw 'Verified Store app required'};[Console]::Write((Join-Path $p[0].InstallLocation 'app\\resources'))"],{encoding:'utf8',timeout:15000,maxBuffer:4096,windowsHide:true,env:{SystemRoot:process.env.SystemRoot,USERPROFILE:home,HOME:home,PATH:path.join(process.env.SystemRoot||'','System32')}});
 if(query.error||query.status!==0||!same(query.stdout.trim(),input.resources))fail();
 const inspect=(file,directory=false,hashedNode=false)=>{const st=fs.lstatSync(file);if(st.isSymbolicLink()||!same(fs.realpathSync(file),file)||(directory?!st.isDirectory():!st.isFile()||!hashedNode&&st.nlink!==1))fail();return st;};
 const config=path.join(home,'.codex/plugins/cache/openai-bundled/unified-computer-use',input.pluginVersion,'.mcp.json');
 let cursor=home;for(const part of path.relative(home,config).split(path.sep)){cursor=path.join(cursor,part);inspect(cursor,cursor!==config);}
 if(inspect(config).size>65536)fail();const vendor=JSON.parse(fs.readFileSync(config,'utf8')),server=vendor?.mcpServers?.cua_repl;
 if(!server||typeof server.command!=='string'||!server.env)fail();
 const node=path.join(input.resources,'cua_node/bin/node.exe'),actual=path.resolve(server.command),runtime=path.join(home,'AppData/Local/OpenAI/Codex/runtimes/cua_node');
 const relative=path.relative(runtime,actual).replaceAll('\\','/');
 if(!same(actual,node)&&!/^([a-f0-9]{16})\/bin\/node\.exe$/.test(relative))fail();
 if(!same(actual,node)){cursor=home;for(const part of path.relative(home,actual).split(path.sep)){cursor=path.join(cursor,part);inspect(cursor,cursor!==actual,cursor===actual);}}
 const hash=file=>{if(inspect(file,false,true).size>256*1024*1024)fail();return crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex')};
 if(hash(actual)!==hash(node))fail();
 const env=server.env,pipe=env.SKY_CUA_NATIVE_PIPE_DIRECTORY;
 if(env.SKY_CUA_NATIVE_PIPE!=='1'||env.NODE_REPL_UNTRUSTED_ENV_ALLOWLIST!=='CODEX_WINDOWS_REGISTERED_CORE'||typeof pipe!=='string'||!/^\\\\\.\\pipe\\codex-computer-use-[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/.test(pipe))fail();
 return {SKY_CUA_NATIVE_PIPE:'1',SKY_CUA_NATIVE_PIPE_DIRECTORY:pipe,NODE_REPL_UNTRUSTED_ENV_ALLOWLIST:'CODEX_WINDOWS_REGISTERED_CORE'};
}
module.exports={readWindowsNativePipe,windowsNativePipeSource:'const readWindowsNativePipe='+readWindowsNativePipe.toString()+';'};
