'use strict';
// Public installer admission only. Never runs installer code or grants identity.
const fs=require('node:fs'),path=require('node:path'),{execFileSync}=require('node:child_process');
const custody=require('./customer-controller-windows-custody.cjs');
const relative='packages/host-setup-shared/src/contracts/customer-windows-codex-release.json';
const schemaRelative='packages/host-setup-shared/src/contracts/customer-windows-codex-release.schema.json';
const resourceName='customer-windows-codex.msix';
const fail=()=>{throw Error('Reviewed native Windows Codex installer resource required');};
function pins(root,source){
 const frozen=name=>execFileSync('git',['-C',root,'show',source+':'+name],{stdio:['ignore','pipe','ignore'],windowsHide:true,maxBuffer:65536});
 const bytes=custody.heldBytes(path.join(root,relative),16384),schemaBytes=custody.heldBytes(path.join(root,schemaRelative),16384);
 if(!bytes.equals(frozen(relative))||!schemaBytes.equals(frozen(schemaRelative)))fail();
 const value=JSON.parse(bytes),schema=JSON.parse(schemaBytes);
 require('./package-customer-mac.cjs').validate(schema,value);
 return value;
}
const inspect=String.raw`
$ErrorActionPreference='Stop'
$r=[Console]::In.ReadToEnd()|ConvertFrom-Json
if((@($r.PSObject.Properties.Name|Sort-Object)-join ',') -cne 'file,version'){throw 'Closed public installer input required'}
$signature=Get-AuthenticodeSignature -LiteralPath $r.file
if($signature.Status -ne 'Valid' -or !$signature.SignerCertificate -or $signature.SignerCertificate.Subject -cne 'CN=50BDFD77-8903-4850-9FFE-6E8522F64D5B'){throw 'Reviewed native OpenAI publisher required'}
Add-Type -AssemblyName System.IO.Compression
$stream=[IO.File]::Open($r.file,[IO.FileMode]::Open,[IO.FileAccess]::Read,[IO.FileShare]::Read)
try{
 $zip=[IO.Compression.ZipArchive]::new($stream,[IO.Compression.ZipArchiveMode]::Read,$true)
 try{
  if($zip.Entries.Count -gt 20000){throw 'Bounded official installer required'}
  $entries=@($zip.Entries|Where-Object {$_.FullName -ceq 'AppxManifest.xml'})
  if($entries.Count -ne 1 -or $entries[0].Length -lt 1 -or $entries[0].Length -gt 65536){throw 'Official installer manifest required'}
  $entry=$entries[0].Open();$settings=[Xml.XmlReaderSettings]::new();$settings.DtdProcessing=[Xml.DtdProcessing]::Prohibit;$settings.XmlResolver=$null
  $reader=[Xml.XmlReader]::Create($entry,$settings)
  try{$doc=[Xml.XmlDocument]::new();$doc.XmlResolver=$null;$doc.Load($reader)}finally{$reader.Dispose();$entry.Dispose()}
  $identity=$doc.DocumentElement.SelectSingleNode('*[local-name()="Identity"]')
  if(!$identity -or $identity.Attributes.Count -ne 4 -or $identity.LocalName -cne 'Identity' -or $identity.GetAttribute('Name') -cne 'OpenAI.Codex' -or $identity.GetAttribute('ProcessorArchitecture') -cne 'x64' -or $identity.GetAttribute('Version') -cne $r.version -or $identity.GetAttribute('Publisher') -cne 'CN=50BDFD77-8903-4850-9FFE-6E8522F64D5B'){throw 'Exact official installer identity required'}
 }finally{$zip.Dispose()}
}finally{$stream.Dispose()}
[Console]::Write('reviewed')`;
function admit({root,source,file}){
 const expected=pins(root,source);
 const verify=target=>{const proof=custody.admitWindowsArtifactFiles([target])[0];if(proof.bytes!==expected.bytes||proof.sha256!==expected.sha256)fail();return proof;};
 const before=verify(file);
 const env={...process.env};for(const name of Object.keys(env))if(name.toLowerCase()==='psmodulepath')delete env[name];
 const inspectInstaller=()=>execFileSync(path.join(process.env.SystemRoot,'System32/WindowsPowerShell/v1.0/powershell.exe'),['-NoLogo','-NoProfile','-NonInteractive','-WindowStyle','Hidden','-Command',inspect],{input:JSON.stringify({file,version:expected.version}),encoding:'utf8',windowsHide:true,timeout:180000,maxBuffer:4096,env});
 let result;
 try { result=inspectInstaller(); }
 catch(error){
  if(error.code!=='ETIMEDOUT')throw error;
  // A Windows trust lookup can time out under runner load. Retry the same
  // read-only inspection only while the pinned installer is still the same file.
  if(verify(file).identity!==before.identity)fail();
  try { result=inspectInstaller(); }
  catch(retryError){
   if(retryError.code!=='ETIMEDOUT')throw retryError;
   throw Error('Timed out checking the pinned Windows Codex installer signature and manifest twice',{cause:retryError});
  }
 }
 const after=verify(file);if(result!=='reviewed'||before.identity!==after.identity)fail();
 return Object.freeze({file,resourceName,bytes:expected.bytes,sha256:expected.sha256,verify(target=file){return verify(target);}});
}
module.exports={pins,admit,resourceName};
