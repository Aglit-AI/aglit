/** Read-only original-profile observation. Serialized into the pinned Host Node,
 * never imported from a mutable guest installation. Caller proves native VM
 * enrollment before this runs; private native control binds the live runtime. */
export async function readCustomerCliGuestBuildInfo(profile:string,nativeControl:(file:string,action:string)=>Promise<any>):Promise<{sourceCommit:string;fingerprint:string;version:string;pid:number;receiptSha256:string}|null>{
  const fs=require('node:fs'),path=require('node:path'),crypto=require('node:crypto'),cp=require('node:child_process');
  const need=(value:unknown)=>{if(!value)throw Error('Original CLI runtime metadata unavailable')};
  const parent=path.dirname(profile),root=path.join(parent,'cli-installation'),receipt=path.join(root,'installation.json');
  if(!fs.existsSync(receipt))return null;
  const canonical=(file:string)=>need(path.isAbsolute(file)&&fs.realpathSync(file)===file&&!fs.lstatSync(file).isSymbolicLink());
  const privateItem=(file:string,directory:boolean)=>{
    canonical(file);const stat=fs.lstatSync(file);need(directory?stat.isDirectory():stat.isFile()&&stat.nlink===1);
    if(process.platform==='win32'){
      const script=String.raw`$ErrorActionPreference='Stop';$r=[Console]::In.ReadToEnd()|ConvertFrom-Json;$sid=[Security.Principal.WindowsIdentity]::GetCurrent().User.Value;$a=Get-Acl -LiteralPath $r.file;if($a.GetOwner([Security.Principal.SecurityIdentifier]).Value -cne $sid -or ($r.directory -and !$a.AreAccessRulesProtected)){throw 'Private original CLI metadata required'};foreach($rule in $a.GetAccessRules($true,$true,[Security.Principal.SecurityIdentifier])){if($rule.AccessControlType -ne 'Allow' -or $rule.IdentityReference.Value -notin @($sid,'S-1-5-18')){throw 'Private original CLI metadata required'}};[Console]::Write('private')`;
      need(cp.execFileSync(path.join(process.env.SystemRoot,'System32/WindowsPowerShell/v1.0/powershell.exe'),['-NoLogo','-NoProfile','-NonInteractive','-Command',script],{input:JSON.stringify({file,directory}),encoding:'utf8',timeout:10000,maxBuffer:1024,windowsHide:true})==='private');
    }else need(stat.uid===process.getuid?.()&&!(stat.mode&0o077));
  };
  const read=(file:string,limit:number)=>{
    canonical(file);const fd=fs.openSync(file,fs.constants.O_RDONLY|(fs.constants.O_NOFOLLOW||0));
    const stamp=(stat:any)=>[stat.dev,stat.ino,stat.nlink,stat.size,stat.mtimeMs,stat.ctimeMs].join(':');
    try{const stat=fs.fstatSync(fd);need(stat.isFile()&&stat.nlink===1&&stat.size>0&&stat.size<=limit&&stamp(stat)===stamp(fs.lstatSync(file)));const data=fs.readFileSync(fd);need(stamp(stat)===stamp(fs.fstatSync(fd))&&stamp(stat)===stamp(fs.lstatSync(file)));return data}finally{fs.closeSync(fd)}
  };
  privateItem(root,true);privateItem(profile,true);privateItem(receipt,false);
  const marker=path.join(profile,'native-local-owner.json');privateItem(marker,false);
  const markerBytes=read(marker,4096),receiptBytes=read(receipt,65536),installation=JSON.parse(receiptBytes.toString('utf8'));
  const ownerSha256=crypto.createHash('sha256').update(markerBytes).digest('hex');
  need(installation.kind==='aglit-computer-use-installation-v1'&&installation.root===root&&installation.profile===profile&&installation.miniComputerOwnerSha256===ownerSha256&&installation.miniComputerBootstrapVersion===1&&
    /^[a-f0-9]{64}$/.test(installation.sha256)&&/^[a-f0-9]{40}$/.test(installation.sourceCommit)&&/^\d+\.\d+\.\d+$/.test(installation.version)&&typeof installation.executable==='string'&&
    ['runtime','runtimes'].some(name=>installation.executable.startsWith(path.join(root,name)+path.sep)));
  canonical(installation.executable);
  const resources=process.platform==='darwin'?path.resolve(path.dirname(installation.executable),'../Resources'):path.join(path.dirname(installation.executable),'resources');
  const infoFile=path.join(resources,'app.asar.unpacked/dist-electron/desktop-app/build-info.json');
  // The manifest lists every packaged file and is well over 64 KiB (about 170 KiB today).
  const info=JSON.parse(read(infoFile,1048576).toString('utf8'));
  need(info.dirty===false&&info.runtimeMinified===true&&info.miniComputerBootstrapVersion===1&&info.gitCommit===installation.sourceCommit&&info.version===installation.version&&/^[a-f0-9]{64}$/.test(info.fingerprint));
  const config=path.join(profile,'ipc/sdk-ipc.json');privateItem(config,false);
  const live=await nativeControl(config,'status');
  need(live?.running===true&&live.bootstrapVersion===1&&live.miniComputerOwnerSha256===ownerSha256&&live.sourceCommit===info.gitCommit&&live.version===info.version&&live.fingerprint===info.fingerprint&&Number.isSafeInteger(live.pid)&&live.pid>1);
  need(read(receipt,65536).equals(receiptBytes)&&read(marker,4096).equals(markerBytes));
  return {sourceCommit:info.gitCommit,fingerprint:info.fingerprint,version:info.version,pid:live.pid,receiptSha256:crypto.createHash('sha256').update(receiptBytes).digest('hex')};
}
