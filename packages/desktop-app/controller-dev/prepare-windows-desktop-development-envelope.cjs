'use strict';
// One-time native Dev envelope; ordinary source generations never call a packager.
const fs=require('node:fs'),path=require('node:path'),crypto=require('node:crypto'),cp=require('node:child_process');
const custody=require('../../../scripts/deploy/customer-controller-windows-custody.cjs');
const sha=bytes=>crypto.createHash('sha256').update(bytes).digest('hex');
function prepareWindowsDesktopDevelopmentEnvelope({host,executable,electronVersion,nodeModuleVersion}){
 if(process.platform!=='win32'||!path.isAbsolute(host)||!path.isAbsolute(executable)||!/^\d+\.\d+\.\d+$/.test(electronVersion)||!/^[1-9][0-9]{1,3}$/.test(nodeModuleVersion))throw Error('Native Windows Dev envelope required');
 const native=path.dirname(executable),selected=[];
 for(const name of fs.readdirSync(native).sort()){
  const file=path.join(native,name),st=fs.lstatSync(file);if(st.isSymbolicLink())throw Error('Native Dev aliases unavailable');
  if(st.isFile())selected.push(file);else if(st.isDirectory()&&name==='locales')for(const leaf of fs.readdirSync(file).sort()){const f=path.join(file,leaf);if(!fs.lstatSync(f).isFile()||fs.lstatSync(f).isSymbolicLink())throw Error('Original locale files required');selected.push(f)}
 }
 const vendorApp=path.join(native,'resources/default_app.asar');if(fs.existsSync(vendorApp))selected.push(vendorApp);
 if(selected.length<5||selected.length>1000)throw Error('Bounded native Dev envelope required');
 const files=[];for(let i=0;i<selected.length;i+=256){const paths=selected.slice(i,i+256),proofs=custody.admitWindowsArtifactFiles(paths,false);for(let j=0;j<paths.length;j++)files.push({path:path.relative(native,paths[j]).split(path.sep).join('/'),bytes:proofs[j].bytes,sha256:proofs[j].sha256})}files.sort((a,b)=>a.path<b.path?-1:a.path>b.path?1:0);
 const key=sha(JSON.stringify({electronVersion,nodeModuleVersion,files})),base=path.join(host,'.dev/windows-store-development/desktop-shell');if(!fs.existsSync(base))custody.createPrivateWindowsDirectory(base);custody.admitWindowsDirectory(base,true);
 const directory=path.join(base,key),descriptor=path.join(base,'envelope.json');
 let envelope;
 if(fs.existsSync(directory)){custody.admitWindowsDirectory(directory,true);envelope=JSON.parse(custody.heldPrivateWindowsBytes(path.join(directory,'envelope.json'),65536));if(envelope.electronVersion!==electronVersion||envelope.nodeModuleVersion!==nodeModuleVersion||JSON.stringify(envelope.files)!==JSON.stringify(files))throw Error('Preserved native Dev envelope differs');const proof=custody.admitWindowsArtifactFiles([envelope.archivePath],true)[0];if(proof.bytes!==envelope.bytes||proof.sha256!==envelope.sha256)throw Error('Preserved native envelope changed');}
 else{
  custody.createPrivateWindowsDirectory(directory);const content=path.join(directory,'native');custody.createPrivateWindowsDirectory(content);
  for(const row of files){const destination=path.join(content,...row.path.split('/'));let parent=content;for(const part of row.path.split('/').slice(0,-1)){parent=path.join(parent,part);if(!fs.existsSync(parent))custody.createPrivateWindowsDirectory(parent)}fs.copyFileSync(path.join(native,...row.path.split('/')),destination,fs.constants.COPYFILE_EXCL);}
  const archivePath=path.join(directory,'native.zip'),system=process.env.SystemRoot,ps=path.join(system,'System32/WindowsPowerShell/v1.0/powershell.exe');
  const program=String.raw`$ErrorActionPreference='Stop';$r=[Console]::In.ReadToEnd()|ConvertFrom-Json;Add-Type -AssemblyName System.IO.Compression;Add-Type -AssemblyName System.IO.Compression.FileSystem;$sid=[Security.Principal.WindowsIdentity]::GetCurrent().User;$acl=[Security.AccessControl.FileSecurity]::new();$acl.SetOwner($sid);$acl.SetAccessRuleProtection($true,$false);foreach($who in @($sid,[Security.Principal.SecurityIdentifier]::new('S-1-5-18'))){$acl.AddAccessRule([Security.AccessControl.FileSystemAccessRule]::new($who,'FullControl','Allow'))};$stream=[IO.FileStream]::new($r.output,[IO.FileMode]::CreateNew,[Security.AccessControl.FileSystemRights]::FullControl,[IO.FileShare]::None,65536,[IO.FileOptions]::WriteThrough,$acl);try{$zip=[IO.Compression.ZipArchive]::new($stream,[IO.Compression.ZipArchiveMode]::Create,$true);try{foreach($file in Get-ChildItem -LiteralPath $r.source -File -Recurse){$name=$file.FullName.Substring($r.source.Length+1).Replace('\','/');[void][IO.Compression.ZipFileExtensions]::CreateEntryFromFile($zip,$file.FullName,$name,[IO.Compression.CompressionLevel]::Fastest)}}finally{$zip.Dispose()};$stream.Flush($true)}finally{$stream.Dispose()}`;
  const result=cp.spawnSync(ps,['-NoLogo','-NoProfile','-NonInteractive','-Command',program],{windowsHide:true,encoding:'utf8',input:JSON.stringify({source:content,output:archivePath}),timeout:180000,maxBuffer:4096});if(result.error||result.status!==0)throw Error('Native Dev envelope staging failed');
  const proof=custody.admitWindowsArtifactFiles([archivePath],true)[0];envelope={kind:'aglit-windows-dev-native-envelope-v1',electronVersion,nodeModuleVersion,executable:path.basename(executable),files,archivePath,bytes:proof.bytes,sha256:proof.sha256};custody.writePrivateWindowsFile(path.join(directory,'envelope.json'),Buffer.from(JSON.stringify(envelope)));
 }
 // Pointer carries public paths/hashes only. Replace only an admitted original pointer.
 if(fs.existsSync(descriptor)){custody.heldPrivateWindowsBytes(descriptor,65536);fs.unlinkSync(descriptor)}custody.writePrivateWindowsFile(descriptor,Buffer.from(JSON.stringify(envelope)));return envelope;
}
module.exports={prepareWindowsDesktopDevelopmentEnvelope};
