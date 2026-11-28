'use strict';
const fs=require('node:fs'),path=require('node:path'),crypto=require('node:crypto'),{execFileSync}=require('node:child_process');
const hash=bytes=>crypto.createHash('sha256').update(bytes).digest('hex');
const {runWindowsNativeCompiler,sourceNames:compilerSources}=require('./run-windows-native-compiler.cjs');
function buildWindowsProfileAcl({root,output,sourceCommit},toolPackage='desktop-app'){
 if(process.platform!=='win32'||process.arch!=='x64'||!path.isAbsolute(output)||! /^[a-f0-9]{40}$/.test(sourceCommit))throw Error('Frozen native Windows profile binding build required');
 const custody=require('../../../scripts/deploy/customer-controller-windows-custody.cjs');custody.admitWindowsDirectory(output,true);
 const names=['packages/desktop-app/native/windows-profile-acl.cpp','packages/desktop-app/scripts/build-windows-profile-acl.cjs',...compilerSources];
 const inputs=names.map(name=>{const file=path.join(root,name),bytes=fs.readFileSync(file);if(!bytes.equals(execFileSync('git',['-c','maintenance.auto=false','-c','gc.auto=0','show',sourceCommit+':'+name],{cwd:root,windowsHide:true,maxBuffer:1048576})))throw Error('Frozen native profile binding source required');return{file,path:name,sha256:hash(bytes)};});
 const vswhere=path.join(process.env['ProgramFiles(x86)']||'C:\\Program Files (x86)','Microsoft Visual Studio/Installer/vswhere.exe');
 const vs=execFileSync(vswhere,['-latest','-products','*','-requires','Microsoft.VisualStudio.Component.VC.Tools.x86.x64','-property','installationPath'],{encoding:'utf8',windowsHide:true}).trim();
 if(!path.isAbsolute(vs))throw Error('Microsoft native C++ compiler required');
 const msvcRoot=path.join(vs,'VC/Tools/MSVC'),msvc=fs.readdirSync(msvcRoot).filter(v=>/^14\.\d+\.\d+$/.test(v)).sort((a,b)=>b.localeCompare(a,undefined,{numeric:true}))[0];
 const kit=path.join(process.env['ProgramFiles(x86)']||'C:\\Program Files (x86)','Windows Kits/10');
 const sdk=fs.readdirSync(path.join(kit,'Include')).filter(v=>/^10\.0\.\d+\.0$/.test(v)&&Number(v.split('.')[2])>=22000).sort((a,b)=>b.localeCompare(a,undefined,{numeric:true}))[0];
 if(!msvc||!sdk)throw Error('Windows 11 SDK and MSVC required');
 const vc=path.join(msvcRoot,msvc),bin=path.join(vc,'bin/Hostx64/x64'),compiler=path.join(bin,'cl.exe');
 // Scope compiler CI mode to this invocation; native descendant closure stays required.
 const environment={...process.env,VC_CL_CIEnvironment:'1',VC_LINK_CIEnvironment:'1',PATH:bin+path.delimiter+path.join(kit,'bin',sdk,'x64')+path.delimiter+(process.env.PATH||''),INCLUDE:[path.join(vc,'include'),...['ucrt','shared','um'].map(name=>path.join(kit,'Include',sdk,name))].join(';'),LIB:[path.join(vc,'lib/x64'),...['ucrt','um'].map(name=>path.join(kit,'Lib',sdk,name,'x64'))].join(';')};
 const file=path.join(output,'windows-profile-acl.node');if(fs.existsSync(file))throw Error('New native profile binding output required');
 // MSVC's driver can abort while linking when its output exceeds MAX_PATH.
 // Use the OS alias of the same admitted directory only for the tool invocation.
 let compilerOutput = output;
 if (file.length >= 260) {
  const powershell = path.join(process.env.SystemRoot, 'System32/WindowsPowerShell/v1.0/powershell.exe');
  compilerOutput = execFileSync(powershell, ['-NoProfile', '-NonInteractive', '-Command',
   '(New-Object -ComObject Scripting.FileSystemObject).GetFolder([Console]::In.ReadToEnd()).ShortPath'],
   {input: output, encoding: 'utf8', windowsHide: true}).trim();
  if (!path.isAbsolute(compilerOutput) || fs.realpathSync.native(compilerOutput) !== fs.realpathSync.native(output))
   throw Error('Original native compiler output directory required');
 }
 runWindowsNativeCompiler({root,sourceCommit,compiler,args:['/nologo','/std:c++17','/EHsc','/O2','/MT','/LD','/W4','/WX','/utf-8','/guard:cf','/Brepro',inputs[0].file,'/Fo'+path.join(compilerOutput,'profile-acl.obj'),'/Fe'+path.join(compilerOutput,'windows-profile-acl.node'),'/link','/DYNAMICBASE','/NXCOMPAT','/HIGHENTROPYVA','/MANIFEST:NO','advapi32.lib'],cwd:compilerOutput,environment,output},toolPackage);
 const bytes=fs.readFileSync(file),descriptor={path:'windows-profile-acl.node',bytes:bytes.length,sha256:hash(bytes)};
 const receipt={kind:'aglit-windows-profile-acl-build-v1',sourceCommit,nodeApiVersion:1,inputs:inputs.map(({path,sha256})=>({path,sha256})),compilerSha256:hash(fs.readFileSync(compiler)),msvc,sdk,...descriptor};
 fs.writeFileSync(path.join(output,'profile-acl-build.json'),JSON.stringify(receipt,null,2)+'\n',{flag:'wx'});return descriptor;
}
module.exports={buildWindowsProfileAcl};
