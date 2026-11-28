'use strict';
const fs=require('node:fs'),path=require('node:path'),crypto=require('node:crypto'),{execFileSync}=require('node:child_process');
const hash=bytes=>crypto.createHash('sha256').update(bytes).digest('hex');
const {runWindowsNativeCompiler,sourceNames:compilerSources}=require('../scripts/run-windows-native-compiler.cjs');
function buildWindowsStoreBilling({root,output,sourceCommit}){
 if(process.platform!=='win32'||process.arch!=='x64'||!path.isAbsolute(output)||fs.existsSync(output))throw Error('New native Windows billing output required');
 const files=['packages/desktop-app/controller-dev/windows-store-billing.cpp','packages/desktop-app/controller-dev/windows-store-billing.manifest',...compilerSources];
 const inputs=files.map(name=>{const file=path.join(root,name),bytes=fs.readFileSync(file);if(sourceCommit&&!bytes.equals(execFileSync('git',['show',sourceCommit+':'+name],{cwd:root,windowsHide:true,maxBuffer:1048576})))throw Error('Frozen billing source required');return{file,path:name,sha256:hash(bytes)};});
 const vswhere=path.join(process.env['ProgramFiles(x86)']||'C:\\Program Files (x86)','Microsoft Visual Studio/Installer/vswhere.exe');
 const vs=execFileSync(vswhere,['-latest','-products','*','-requires','Microsoft.VisualStudio.Component.VC.Tools.x86.x64','-property','installationPath'],{encoding:'utf8',windowsHide:true}).trim();
 if(!path.isAbsolute(vs))throw Error('Microsoft native C++ compiler required');
 const msvcRoot=path.join(vs,'VC/Tools/MSVC'),msvc=fs.readdirSync(msvcRoot).filter(v=>/^14\.\d+\.\d+$/.test(v)).sort((a,b)=>b.localeCompare(a,undefined,{numeric:true}))[0];
 const kit=path.join(process.env['ProgramFiles(x86)']||'C:\\Program Files (x86)','Windows Kits/10');
 const sdk=fs.readdirSync(path.join(kit,'Include')).filter(v=>/^10\.0\.\d+\.0$/.test(v)&&Number(v.split('.')[2])>=22000).sort((a,b)=>b.localeCompare(a,undefined,{numeric:true}))[0];
 if(!msvc||!sdk)throw Error('Windows 11 SDK and MSVC required');
 const vc=path.join(msvcRoot,msvc),bin=path.join(vc,'bin/Hostx64/x64'),compiler=path.join(bin,'cl.exe');
 // Scope compiler CI mode to this invocation; native descendant closure stays required.
 const environment={...process.env,VC_CL_CIEnvironment:'1',VC_LINK_CIEnvironment:'1',PATH:bin+path.delimiter+path.join(kit,'bin',sdk,'x64')+path.delimiter+(process.env.PATH||''),
  INCLUDE:[path.join(vc,'include'),...['ucrt','shared','um','winrt','cppwinrt'].map(name=>path.join(kit,'Include',sdk,name))].join(';'),
  LIB:[path.join(vc,'lib/x64'),...['ucrt','um'].map(name=>path.join(kit,'Lib',sdk,name,'x64'))].join(';')};
 fs.mkdirSync(output,{recursive:false});
 const executable=path.join(output,'AglitStoreBilling.exe');
 // Keep compiler-emitted source locations relative so private build paths do not ship.
 runWindowsNativeCompiler({root,sourceCommit,compiler,args:['/nologo','/std:c++20','/EHsc','/O2','/MT','/utf-8','/guard:cf','/Brepro',files[0],'/Fo'+path.join(output,'billing.obj'),'/Fe'+executable,
  '/link','/SUBSYSTEM:WINDOWS','/DYNAMICBASE','/NXCOMPAT','/HIGHENTROPYVA','/MANIFEST:EMBED','/MANIFESTINPUT:'+inputs[1].file,
  'windowsapp.lib','ole32.lib','shell32.lib','user32.lib','advapi32.lib'],cwd:root,environment,output},'desktop-store-controller');
 const bytes=fs.readFileSync(executable),receipt={kind:'aglit-windows-store-billing-build-v1',sourceCommit:sourceCommit||null,inputs:inputs.map(({path,sha256})=>({path,sha256})),compilerSha256:hash(fs.readFileSync(compiler)),msvc,sdk,executable,bytes:bytes.length,sha256:hash(bytes),storeSigned:false};
 fs.writeFileSync(path.join(output,'billing-build.json'),JSON.stringify(receipt,null,2)+'\n',{flag:'wx'});return receipt;
}
module.exports={buildWindowsStoreBilling};
