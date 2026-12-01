'use strict';
// Source development reuses Microsoft's existing Store catalogue. This does
// not compile, sign, republish or grant access to any guest or account.
const fs=require('node:fs'),path=require('node:path'),crypto=require('node:crypto'),cp=require('node:child_process');
const custody=require('../../../scripts/deploy/customer-controller-windows-custody.cjs');
const pins=require('../scripts/windows-openvmm-pins.cjs');
const {isUtf8}=require('node:buffer');
const hash=bytes=>crypto.createHash('sha256').update(bytes).digest('hex');
// Git may check out C# as CRLF on Windows. Admit only that text conversion;
// the executed native payload remains the exact pinned Store bytes.
function matchesStoreNativeSource(current,frozen){
 if(!isUtf8(current)||!isUtf8(frozen))return false;
 const canonical=current.toString('utf8').replace(/\r\n/g,'\n');
 return !canonical.includes('\r')&&(current.equals(frozen)||Buffer.from(canonical,'utf8').equals(frozen));
}
const need=value=>{if(!value)throw Error('Original Store native source bundle required');};
const paths={engine:'openvmm.exe',firmware:'MSVM.fd',diskTool:'openvmm-img.exe',stateTool:'vmgstool.exe',proxy:'aglit-openvmm-proxy.exe',relay:'aglit-openvmm-relay.exe',sshArchive:'OpenSSH-Win64.zip',ssh:'openssh/ssh.exe',sftp:'openssh/sftp.exe',keygen:'openssh/ssh-keygen.exe',crypto:'openssh/libcrypto.dll',notices:'NOTICE.txt'};
function read(file,maximum){
 for(let at=file;;at=path.dirname(at)){need(!fs.lstatSync(at).isSymbolicLink()&&fs.realpathSync(at).toLowerCase()===at.toLowerCase());if(at===path.dirname(at))break;}
 const named=fs.lstatSync(file),fd=fs.openSync(file,fs.constants.O_RDONLY|fs.constants.O_NOFOLLOW);
 try{const before=fs.fstatSync(fd);need(before.isFile()&&before.nlink>=1&&before.size>0&&before.size<=maximum&&before.dev===named.dev&&before.ino===named.ino);const bytes=fs.readFileSync(fd),after=fs.fstatSync(fd),now=fs.lstatSync(file);need(['dev','ino','size','mtimeMs','ctimeMs'].every(k=>before[k]===after[k]&&before[k]===now[k]));return bytes;}finally{fs.closeSync(fd);}
}
function originalPackage(identity){
 const script=String.raw`$ErrorActionPreference='Stop';$ProgressPreference='SilentlyContinue';$r=[Console]::In.ReadToEnd()|ConvertFrom-Json
$p=@(Get-AppxPackage -Name $r.name)
if($p.Count-ne1-or[int]$p[0].SignatureKind-ne3-or$p[0].IsDevelopmentMode-or$p[0].Name-cne$r.name){throw 'Original Microsoft Store package required'}
@{name=$p[0].Name;fullName=$p[0].PackageFullName;root=$p[0].InstallLocation;signatureKind=3}|ConvertTo-Json -Compress`;
 const env={...process.env};for(const key of Object.keys(env))if(key.toLowerCase()==='psmodulepath')delete env[key];
 const result=JSON.parse(cp.execFileSync(path.join(process.env.SystemRoot,'System32/WindowsPowerShell/v1.0/powershell.exe'),['-NoProfile','-NonInteractive','-EncodedCommand',Buffer.from(script,'utf16le').toString('base64')],{input:JSON.stringify({name:identity}),encoding:'utf8',env,windowsHide:true,timeout:20000,stdio:['pipe','pipe','pipe']}));
 need(Object.keys(result).sort().join(',')==='fullName,name,root,signatureKind'&&result.name===identity&&result.signatureKind===3&&typeof result.fullName==='string'&&result.fullName.startsWith(identity+'_')&&typeof result.root==='string'&&path.isAbsolute(result.root)&&path.resolve(result.root)===result.root&&path.basename(result.root)===result.fullName&&path.dirname(result.root).toLowerCase()===path.join(process.env.ProgramFiles,'WindowsApps').toLowerCase());return {name:result.name,fullName:result.fullName,root:result.root,signatureKind:3};
}
function prepareWindowsStoreSourceNative(host){
 need(process.platform==='win32'&&process.arch==='x64'&&path.resolve(host)===host);
 const root=path.resolve(host,'../..');need(root===fs.realpathSync(path.resolve(__dirname,'../../..')));
 const identity=JSON.parse(read(path.join(root,'packages/desktop-app/windows-store-identity.json'),16384)).identityName,original=originalPackage(identity),resources=path.join(original.root,'app/resources');
 const entryBytes=read(path.join(resources,'customer-host-entry.json'),16384),descriptorBytes=read(path.join(resources,'windows-openvmm-assets.json'),16384),entry=JSON.parse(entryBytes),descriptor=JSON.parse(descriptorBytes);
 need(entry.kind==='aglit-customer-controller-entry-v1'&&/^[a-f0-9]{40}$/.test(entry.sourceCommit)&&descriptor.kind==='aglit-windows-openvmm-assets-v1'&&descriptor.sourceCommit===entry.sourceCommit&&descriptor.engineSourceCommit===pins.engineSourceCommit&&Object.keys(descriptor).sort().join(',')==='engineSourceCommit,files,kind,sourceCommit'&&Object.keys(descriptor.files).sort().join(',')===Object.keys(paths).sort().join(','));
 // Keep the exact public baseline supplied by this admitted Store package;
 // the guest installer independently parses it and verifies its archive/files.
 const baselineBytes=read(path.join(resources,'customer-windows-guest-baseline.json'),3*1024**2);
 const transport=require('../../host-setup-shared/src/contracts/customer-windows-host-transport.json').node;
 const transportBytes=read(path.join(resources,'windows-host-transport/node.exe'),134217728);
 need(transportBytes.length===transport.bytes&&hash(transportBytes)===transport.sha256);
 const git=args=>cp.execFileSync('git',['-c','maintenance.auto=false','-c','gc.auto=0',...args],{cwd:root,windowsHide:true,maxBuffer:1048576,stdio:['ignore','pipe','pipe']});
 const sources={};
 for(const key of ['proxy','relay']){
  const leaf='native/openvmm-vsock-'+key+'.cs';
  const relative='packages/desktop-app/'+leaf;
  const current=read(path.join(root,relative),1048576);
  // Installed Store builds before the move pinned the same bytes under Host.
  // A synced project intentionally has no .git; it cannot read the frozen
  // commit, so it says so and records the LF-normalized checked-out source.
  if(!fs.existsSync(path.join(root,'.git'))){
   console.warn('[dev] Synced project has no .git; skipping the frozen-source comparison for '+relative+' (Store native bytes are still verified against their pins).');
   need(isUtf8(current));sources[key]=hash(Buffer.from(current.toString('utf8').replace(/\r\n/g,'\n'),'utf8'));continue;
  }
  const original=git(['ls-tree',entry.sourceCommit,'--',relative]).length?relative:'packages/host-app/'+leaf;
  const frozen=git(['show',entry.sourceCommit+':'+original]);
  need(matchesStoreNativeSource(current,frozen));sources[key]=hash(frozen);
 }
 const bytes={};for(const [key,relative] of Object.entries(paths)){const row=descriptor.files[key];need(row&&Object.keys(row).sort().join(',')==='bytes,path,sha256'&&row.path==='windows-openvmm/'+relative&&Number.isSafeInteger(row.bytes)&&row.bytes>0&&row.bytes<=134217728&&/^[a-f0-9]{64}$/.test(row.sha256));const value=read(path.join(resources,...row.path.split('/')),134217728);need(value.length===row.bytes&&hash(value)===row.sha256);if(pins.files[key])need(row.sha256===pins.files[key].sha256);if(key==='notices')need(row.sha256===pins.notices.sha256&&row.bytes===pins.notices.bytes);bytes[row.path]=value;}
 const provenance={kind:'aglit-store-native-source-reuse-v1',package:original,sourceCommit:entry.sourceCommit,authoredSources:sources,descriptorSha256:hash(descriptorBytes),guestBaselineDescriptorSha256:hash(baselineBytes),hostTransportSha256:hash(transportBytes),producerSha256:hash(read(__filename,1048576)),freshCompilation:false};
 const base=path.join(require('../../../scripts/deploy/pipeline-storage-paths.cjs').buildRoot(),'source-native');if(!fs.existsSync(base))custody.createPrivateWindowsChild(path.dirname(base),base);custody.admitWindowsDirectory(base,true);
 const output=path.join(base,hash(Buffer.from(JSON.stringify(provenance))));
 bytes['windows-host-transport/node.exe']=transportBytes;bytes['customer-windows-guest-baseline.json']=baselineBytes;bytes['customer-host-entry.json']=entryBytes;bytes['windows-openvmm-assets.json']=descriptorBytes;bytes['source-native-provenance.json']=Buffer.from(JSON.stringify(provenance)+'\n');
 if(!fs.existsSync(output)){custody.createPrivateWindowsChild(base,output);for(const dir of ['windows-openvmm','windows-openvmm/openssh','windows-host-transport']){const target=path.join(output,...dir.split('/'));custody.createPrivateWindowsChild(path.dirname(target),target);}for(const [relative,value] of Object.entries(bytes)){const file=path.join(output,...relative.split('/'));if(value.length<=4194304)custody.writePrivateWindowsFile(file,value);else{fs.writeFileSync(file,value,{flag:'wx',mode:0o600});need(custody.heldPrivateWindowsBytes(file,value.length).equals(value));}}}
 custody.admitWindowsDirectory(output,true);
 const actual=[];const walk=directory=>{for(const leaf of fs.readdirSync(directory)){const file=path.join(directory,leaf),stat=fs.lstatSync(file);need(!stat.isSymbolicLink());if(stat.isDirectory()){need(['windows-openvmm','windows-openvmm/openssh','windows-host-transport'].includes(path.relative(output,file).split(path.sep).join('/')));walk(file);}else{need(stat.isFile()&&stat.nlink===1);actual.push(path.relative(output,file).split(path.sep).join('/'));}}};walk(output);need(JSON.stringify(actual.sort())===JSON.stringify(Object.keys(bytes).sort()));
 for(const [relative,value] of Object.entries(bytes)){const file=path.join(output,...relative.split('/'));need(fs.lstatSync(file).nlink===1&&read(file,134217728).equals(value));}
 need(JSON.stringify(originalPackage(identity))===JSON.stringify(original));
 return{root:output,provenance};
}
module.exports={prepareWindowsStoreSourceNative,matchesStoreNativeSource};
