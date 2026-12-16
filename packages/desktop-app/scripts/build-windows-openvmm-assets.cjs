'use strict';
const fs=require('node:fs'),path=require('node:path'),{createHash,randomUUID}=require('node:crypto'),{execFileSync}=require('node:child_process');
const pins=require('./windows-openvmm-pins.cjs');
const {windowsNativeBuildRequire}=require('./windows-native-build-require.cjs');
const hash=bytes=>createHash('sha256').update(bytes).digest('hex');
const read=(file,maximum,singleLink=true)=>{
 if(typeof file!=='string'||!path.isAbsolute(file)||path.resolve(file)!==file)throw Error('Absolute OpenVMM build input required');
 for(let at=file;;at=path.dirname(at)){if(fs.lstatSync(at).isSymbolicLink()||fs.realpathSync(at).toLowerCase()!==at.toLowerCase())throw Error('Canonical OpenVMM build input required');if(at===path.dirname(at))break;}
 const s=fs.lstatSync(file);if(!s.isFile()||(singleLink&&s.nlink!==1)||s.size<1||s.size>maximum)throw Error('Bounded OpenVMM build input required');return fs.readFileSync(file);
};
/** Build-only assembly. No download, feature installation, credentials or guest
 * execution occurs here. The resulting descriptor grants no runtime authority. */
function buildWindowsOpenVmmAssets(options,toolPackage='desktop-app'){
 if(!options||typeof options!=='object'||Array.isArray(options)||Object.keys(options).sort().join(',')!=='notices,output,root,sourceCommit,sources')throw Error('Closed OpenVMM build options required');
 const {root,output,sourceCommit,sources,notices}=options;
 const own=windowsNativeBuildRequire(root,toolPackage);
 if(own('adm-zip/package.json').version!=='0.6.1'||own('ajv/package.json').version!=='8.20.0')throw Error('Pinned OpenVMM resource build dependencies required');
 if(process.platform!=='win32'||process.arch!=='x64'||typeof sourceCommit!=='string'||!/^[a-f0-9]{40}$/.test(sourceCommit)||typeof output!=='string'||!path.isAbsolute(output)||path.resolve(output)!==output||fs.existsSync(output)||!sources||Object.keys(sources).sort().join(',')!==Object.keys(pins.files).sort().join(','))throw Error('New pinned native Windows OpenVMM build required');
 const validate=new (own('ajv/dist/2020').default)({strict:true}).compile(require('../schema/windows-openvmm-assets.schema.json'));
 const {admitWindowsDirectory,createPrivateWindowsChild}=require('../../../scripts/deploy/customer-controller-windows-custody.cjs');
 const requiredFiles=toolPackage==='desktop-app'?{...pins.files,engine:pins.desktopEngine}:pins.files;
 const inputs=Object.entries(requiredFiles).map(([key,pin])=>{const bytes=read(sources[key],128*1024**2);if(hash(bytes)!==pin.sha256)throw Error('Pinned OpenVMM build bytes required: '+key);return{key,name:pin.name,bytes};});
 const helperInputs=[['proxy','packages/desktop-app/native/openvmm-vsock-proxy.cs'],['relay','packages/desktop-app/native/openvmm-vsock-relay.cs']].map(([key,name])=>{
  const file=path.join(root,name),bytes=read(file,1024**2),frozen=execFileSync('git',['show',sourceCommit+':'+name],{cwd:root,windowsHide:true,maxBuffer:1024**2});
  if(!bytes.equals(frozen))throw Error('Frozen native OpenVMM helper source required');return{key,file,name,sha256:hash(bytes)};
 });
 const noticeBytes=read(notices,4*1024**2),zip=new (own('adm-zip'))(inputs.find(row=>row.key==='sshArchive').bytes);
 if(noticeBytes.length!==pins.notices.bytes||hash(noticeBytes)!==pins.notices.sha256)throw Error('Reviewed upstream OpenVMM distribution notices required');
 const zipEntry=name=>{const entries=zip.getEntries().filter(row=>row.entryName==='OpenSSH-Win64/'+name);if(entries.length!==1||entries[0].isDirectory||entries[0].header.size<1||entries[0].header.size>32*1024**2)throw Error('Fixed Microsoft OpenSSH archive entry required');return entries[0].getData();};
 const clients=['ssh.exe','sftp.exe','ssh-keygen.exe','libcrypto.dll'].map((name,i)=>({key:['ssh','sftp','keygen','crypto'][i],name:'openssh/'+name,bytes:zipEntry(name)}));
 const sshNotices=Buffer.concat([Buffer.from('\n\nMicrosoft OpenSSH distribution\n\n'),zipEntry('LICENSE.txt'),Buffer.from('\n'),zipEntry('NOTICE.txt')]);
 const combinedNotices=noticeBytes.subarray(-sshNotices.length).equals(sshNotices)?noticeBytes:Buffer.concat([noticeBytes,sshNotices]);
 if(combinedNotices.length!==pins.notices.bytes||hash(combinedNotices)!==pins.notices.sha256)throw Error('Reviewed complete upstream distribution notices required');
 // Windows servicing keeps its compiler as a hard link. This is a fixed OS
 // build tool, not a packaged input; every copied resource still requires one link.
 const compiler=path.join(process.env.SystemRoot,'Microsoft.NET/Framework64/v4.0.30319/csc.exe');read(compiler,32*1024**2,false);
 admitWindowsDirectory(path.dirname(output),false);createPrivateWindowsChild(path.dirname(output),output);
 const resources=path.join(output,'windows-openvmm');createPrivateWindowsChild(output,resources);createPrivateWindowsChild(resources,path.join(resources,'openssh'));
 const files={};
 const write=(key,name,bytes)=>{fs.writeFileSync(path.join(resources,name),bytes,{flag:'wx'});files[key]={path:'windows-openvmm/'+name,bytes:bytes.length,sha256:hash(bytes)};};
 for(const row of [...inputs,...clients])write(row.key,row.name,row.bytes);
 // Framework csc cannot create its temporary output under a long frozen-source path.
 // Compile in a fresh short private Pipeline directory, then retain the verified bytes.
 const scratchParent=require('../../../scripts/deploy/pipeline-storage-paths.cjs').buildRoot();
 const scratch=path.join(scratchParent,'csc-'+randomUUID());
 if(scratch.length>180)throw Error('Short private compiler directory required');
 createPrivateWindowsChild(scratchParent,scratch);
 const environment={...process.env};for(const key of Object.keys(environment))if(['temp','tmp'].includes(key.toLowerCase()))delete environment[key];
 environment.TEMP=scratch;environment.TMP=scratch;
 for(const input of helperInputs){
  const name=input.key==='proxy'?'aglit-openvmm-proxy.exe':'aglit-openvmm-relay.exe',target=path.join(scratch,name);
  execFileSync(compiler,['/nologo','/platform:x64','/optimize+',input.key==='relay'?'/target:winexe':'/target:exe',...(input.key==='relay'?['/reference:System.Management.dll','/reference:System.Windows.Forms.dll','/reference:System.Drawing.dll']:[]),'/out:'+target,input.file],{cwd:scratch,env:environment,windowsHide:true,timeout:60000,maxBuffer:1024**2});
  const bytes=read(target,4*1024**2);fs.writeFileSync(path.join(resources,name),bytes,{flag:'wx'});files[input.key]={path:'windows-openvmm/'+name,bytes:bytes.length,sha256:hash(bytes)};
 }
 fs.rmSync(scratch,{recursive:true});
 write('notices','NOTICE.txt',combinedNotices);
 const descriptor={kind:'aglit-windows-openvmm-assets-v1',sourceCommit,engineSourceCommit:pins.engineSourceCommit,files};
 if(!validate(descriptor))throw Error('Closed installed OpenVMM descriptor required');
 // Recheck named inputs after compilation; a receipt cannot admit changed code.
 for(const row of inputs)if(!read(sources[row.key],128*1024**2).equals(row.bytes))throw Error('OpenVMM input changed during build');
 for(const input of helperInputs)if(hash(read(input.file,1024**2))!==input.sha256)throw Error('OpenVMM helper source changed during build');
 if(!read(notices,4*1024**2).equals(noticeBytes))throw Error('OpenVMM notices changed during build');
 fs.writeFileSync(path.join(output,'windows-openvmm-assets.json'),JSON.stringify(descriptor,null,2)+'\n',{flag:'wx'});
 return descriptor;
}
module.exports={buildWindowsOpenVmmAssets};
