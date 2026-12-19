'use strict';
const fs=require('node:fs');
const path=require('node:path');
const {spawnSync}=require('node:child_process');
const {createHash}=require('node:crypto');
const root=path.resolve(__dirname,'..');
if(process.platform!=='win32')throw Error('Windows native compiler required');
const authored=path.join(root,'native/windows-system-prompt/Broker.cs');
const runtime=path.join(root,'native/windows-system-prompt/Runtime.cs');
const brokerBytes=fs.readFileSync(authored),runtimeBytes=fs.readFileSync(runtime);
const program=fs.readFileSync(path.join(root,'api/src/services/core/system-prompt/windows-system-prompt-program.ts'),'utf8');
const native=program.match(/-TypeDefinition @"\r?\n([\s\S]*?)\r?\n"@/);
if(!native)throw Error('Exact authored Windows native program required');
// Sign the immutable generation before either compiler pins the executable.
// The final tree pass preserves signed files. Dev and unsigned builds must
// never reuse a generation from a release signer (or vice versa).
const signing=require('./utils/windows-artifact-signing.cjs');
const release=process.env.AGLIT_GITHUB_RELEASE==='1'&&process.env.AGLIT_GITHUB_RELEASE_PACKAGE==='desktop-app';
const signer=release&&process.env.SKIP_CODE_SIGNING!=='1'&&!process.env.AGLIT_GITHUB_WINDOWS_SIGNING_POLICY
 ? signing.settings() : null;
const publisher=signer&&[signer.endpoint,signer.accountName,signer.certificateProfileName,
 signer.publisherSubject,signer.publisherProfileEku];
const sourceSha256=createHash('sha256').update(brokerBytes).update(runtimeBytes).update(native[1])
 .update(fs.readFileSync(__filename)).update(JSON.stringify(publisher)).digest('hex');
// Retain immutable native generations while an earlier approval/worker owns its
// executable. Never overwrite an image held by an existing OS launch request.
const output=path.join(require('node:os').homedir(),'.aglit-ai/pipelines/windows-system-prompt-broker',sourceSha256.slice(0,16));fs.mkdirSync(output,{recursive:true});
const source=path.join(output,'PromptUi.cs');fs.writeFileSync(source,native[1]);
const brokerSource=path.join(output,'Broker.cs'),runtimeSource=path.join(output,'Runtime.cs');fs.writeFileSync(brokerSource,brokerBytes);fs.writeFileSync(runtimeSource,runtimeBytes);
const identity=path.join(output,'BuildIdentity.cs');fs.writeFileSync(identity,`internal static class PromptBuild { public const string SourceSha256="${sourceSha256}"; }\n`);
const compiler='C:\\Windows\\Microsoft.NET\\Framework64\\v4.0.30319\\csc.exe';
const framework=path.dirname(compiler),uia='C:\\Windows\\Microsoft.NET\\Framework64\\v4.0.30319\\WPF';
const executable=path.join(output,'PromptBroker.exe');
const saved=path.join(output,'build.json');
function writeIdentity(receipt){
 const resource={kind:'aglit-windows-system-prompt-resource-v1',version:1,sourceSha256,sha256:receipt.sha256};
 const file=path.join(root,'api/src/generated/windows-system-prompt-native-identity.ts');fs.mkdirSync(path.dirname(file),{recursive:true});
 const text='export const windowsSystemPromptNativeIdentity = '+JSON.stringify(resource)+' as const;\n';
 if(!fs.existsSync(file)||fs.readFileSync(file,'utf8')!==text)fs.writeFileSync(file,text);
}
if(fs.existsSync(saved)&&fs.existsSync(executable)){
 const previous=JSON.parse(fs.readFileSync(saved,'utf8'));
 if(previous.kind!=='aglit-system-prompt-native-build-v1'||previous.sourceSha256!==sourceSha256||previous.executable!==executable||previous.sha256!==createHash('sha256').update(fs.readFileSync(executable)).digest('hex'))throw Error('Existing immutable helper generation changed');
 if(signer)signing.verifyPublisher([executable],signer);
 writeIdentity(previous);console.log(JSON.stringify(previous));process.exit(0);
}
const result=spawnSync(compiler,['/nologo','/target:exe','/platform:x64','/optimize+',`/out:${executable}`,
 `/reference:${path.join(framework,'System.Web.Extensions.dll')}`,`/reference:${path.join(framework,'Microsoft.CSharp.dll')}`,
 `/reference:${path.join(framework,'System.Management.dll')}`,
 `/reference:${path.join(uia,'UIAutomationClient.dll')}`,`/reference:${path.join(uia,'UIAutomationTypes.dll')}`,
 brokerSource,runtimeSource,source,identity],{stdio:'inherit',windowsHide:true,timeout:30000});
if(result.status!==0)process.exit(result.status??1);
if(!fs.readFileSync(brokerSource).equals(brokerBytes)||!fs.readFileSync(runtimeSource).equals(runtimeBytes)||fs.readFileSync(source,'utf8')!==native[1])throw Error('Native compiler source snapshot changed');
if(signer&&signing.signFiles([executable],signer).length!==1)throw Error('Expected a newly signed Windows prompt helper');
const receipt={kind:'aglit-system-prompt-native-build-v1',executable,sourceSha256,
 sha256:createHash('sha256').update(fs.readFileSync(executable)).digest('hex')};
fs.writeFileSync(path.join(output,'build.json'),JSON.stringify(receipt,null,2)+'\n');
fs.writeFileSync(path.join(output,'resource.json'),JSON.stringify({kind:'aglit-windows-system-prompt-resource-v1',version:1,sourceSha256,sha256:receipt.sha256})+'\n');
writeIdentity(receipt);
console.log(JSON.stringify(receipt));
