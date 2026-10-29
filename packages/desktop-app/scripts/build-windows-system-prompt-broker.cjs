'use strict';
const fs=require('node:fs');
const path=require('node:path');
const {spawnSync}=require('node:child_process');
const {createHash}=require('node:crypto');
const root=path.resolve(__dirname,'..');
if(process.platform!=='win32')throw Error('Windows native compiler required');
const authored=path.join(root,'native/windows-system-prompt/Broker.cs');
const program=fs.readFileSync(path.join(root,'api/src/services/core/system-prompt/windows-system-prompt-program.ts'),'utf8');
const native=program.match(/-TypeDefinition @"\r?\n([\s\S]*?)\r?\n"@/);
if(!native)throw Error('Exact authored Windows native program required');
const sourceSha256=createHash('sha256').update(fs.readFileSync(authored)).update(native[1]).digest('hex');
// Retain immutable native generations while an earlier approval/worker owns its
// executable. Never overwrite an image held by an existing OS launch request.
const output=path.join(root,'.cache/windows-system-prompt-broker',sourceSha256.slice(0,16));fs.mkdirSync(output,{recursive:true});
const source=path.join(output,'PromptUi.cs');fs.writeFileSync(source,native[1]);
const compiler='C:\\Windows\\Microsoft.NET\\Framework64\\v4.0.30319\\csc.exe';
const framework=path.dirname(compiler),uia='C:\\Windows\\Microsoft.NET\\Framework64\\v4.0.30319\\WPF';
const executable=path.join(output,'PromptBroker.exe');
const result=spawnSync(compiler,['/nologo','/target:exe','/platform:x64','/optimize+',`/out:${executable}`,
 `/reference:${path.join(framework,'System.Web.Extensions.dll')}`,`/reference:${path.join(framework,'Microsoft.CSharp.dll')}`,
 `/reference:${path.join(uia,'UIAutomationClient.dll')}`,`/reference:${path.join(uia,'UIAutomationTypes.dll')}`,
 authored,source],{stdio:'inherit',windowsHide:true,timeout:30000});
if(result.status!==0)process.exit(result.status??1);
const receipt={kind:'aglit-system-prompt-native-build-v1',executable,sourceSha256,
 sha256:createHash('sha256').update(fs.readFileSync(executable)).digest('hex')};
fs.writeFileSync(path.join(output,'build.json'),JSON.stringify(receipt,null,2)+'\n');
console.log(JSON.stringify(receipt));
