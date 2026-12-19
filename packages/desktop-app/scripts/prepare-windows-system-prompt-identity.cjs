'use strict';
const fs=require('node:fs'),path=require('node:path'),cp=require('node:child_process');
const root=path.resolve(__dirname,'..');
function prepareWindowsSystemPromptIdentity(){
if(process.platform==='win32'){
 const result=cp.spawnSync(process.execPath,[path.join(__dirname,'build-windows-system-prompt-broker.cjs')],{stdio:'inherit',windowsHide:true,timeout:35*60*1000});
 if(result.error||result.status!==0)throw Error('Native Windows system-prompt identity preparation failed');
}else{
 const file=path.join(root,'api/src/generated/windows-system-prompt-native-identity.ts');fs.mkdirSync(path.dirname(file),{recursive:true});
 const text='export const windowsSystemPromptNativeIdentity: {kind:string;version:number;sourceSha256:string;sha256:string}|null = null;\n';
 if(!fs.existsSync(file)||fs.readFileSync(file,'utf8')!==text)fs.writeFileSync(file,text);
}
}
module.exports={prepareWindowsSystemPromptIdentity};
if(require.main===module)prepareWindowsSystemPromptIdentity();
