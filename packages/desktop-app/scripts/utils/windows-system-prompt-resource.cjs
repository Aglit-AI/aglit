'use strict';
const fs=require('node:fs'),path=require('node:path'),crypto=require('node:crypto'),cp=require('node:child_process');
const hash=bytes=>crypto.createHash('sha256').update(bytes).digest('hex');
function compiledIdentity(){
 if(process.platform!=='win32')throw Error('Native Windows helper compiler required');
 const root=path.resolve(__dirname,'../..');
 const identity=fs.readFileSync(path.join(root,'api/src/generated/windows-system-prompt-native-identity.ts'),'utf8').match(/^export const windowsSystemPromptNativeIdentity = (\{[^\n]+\}) as const;\r?\n$/);
 if(!identity)throw Error('Precompiled Windows prompt identity required');return JSON.parse(identity[1]);
}
function verifyWindowsSystemPromptResource(resources){
 const directory=path.join(resources,'windows-system-prompt');
 const expected=compiledIdentity();
 const resource=JSON.parse(fs.readFileSync(path.join(directory,'resource.json'),'utf8'));
 if(JSON.stringify(resource)!==JSON.stringify(expected)||
    hash(fs.readFileSync(path.join(directory,'PromptBroker.exe')))!==expected.sha256)
  throw Error('Packaged Windows prompt helper differs from the identity compiled into Desktop');
}
function prepareWindowsSystemPromptResource(resources){
 const root=path.resolve(__dirname,'../..');
 const expected=compiledIdentity();
 const result=cp.spawnSync(process.execPath,[path.join(root,'scripts/build-windows-system-prompt-broker.cjs')],{encoding:'utf8',windowsHide:true,timeout:35*60*1000,maxBuffer:32768});
 if(result.status!==0)throw Error('Native system-prompt helper compilation failed');
 const built=JSON.parse(result.stdout.trim().split(/\r?\n/).at(-1));
 if(built.kind!=='aglit-system-prompt-native-build-v1'||!/^[a-f0-9]{64}$/.test(built.sourceSha256)||!/^[a-f0-9]{64}$/.test(built.sha256)||hash(fs.readFileSync(built.executable))!==built.sha256)throw Error('Native system-prompt source/hash pair required');
 if(expected.sourceSha256!==built.sourceSha256||expected.sha256!==built.sha256)throw Error('Native helper differs from the identity compiled into Desktop');
 const directory=path.join(resources,'windows-system-prompt');fs.mkdirSync(directory,{recursive:true});
 const executable=path.join(directory,'PromptBroker.exe'),descriptor=path.join(directory,'resource.json');
 fs.copyFileSync(built.executable,executable,fs.constants.COPYFILE_EXCL);
 const resource={kind:'aglit-windows-system-prompt-resource-v1',version:1,sourceSha256:built.sourceSha256,sha256:built.sha256};
 fs.writeFileSync(descriptor,JSON.stringify(resource)+'\n',{flag:'wx'});
 verifyWindowsSystemPromptResource(resources);
 return resource;
}
module.exports={prepareWindowsSystemPromptResource,verifyWindowsSystemPromptResource};
