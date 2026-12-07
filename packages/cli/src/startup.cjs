'use strict';
const fs=require('node:fs'),path=require('node:path'),os=require('node:os'),crypto=require('node:crypto');
const {execFileSync}=require('node:child_process');
const need=(value,message)=>{if(!value)throw Error(message);};
const xml=value=>value.replaceAll('&','&amp;').replaceAll('<','&lt;').replaceAll('>','&gt;').replaceAll('"','&quot;').replaceAll("'",'&apos;');
const ps=value=>"'"+value.replaceAll("'","''")+"'";
function privateJson(file){
 const s=fs.lstatSync(file);need(s.isFile()&&!s.isSymbolicLink()&&s.nlink===1&&s.size<=65536&&fs.realpathSync(file)===file&&
  (process.platform==='win32'||s.uid===process.getuid()&&!(s.mode&0o077)),'Private CLI startup record required');
 return JSON.parse(fs.readFileSync(file,'utf8'));
}
function startupPlan(input){
 const {root,profile,environment,executable}=input;
 need(['production','dev','staging'].includes(environment),'Explicit CLI startup environment required');
 const suffix=environment==='production'?'':' ('+(environment==='dev'?'Dev':'Staging')+')';
 const name='Aglit Computer Use'+suffix;
 const base=process.platform==='darwin'?path.join(os.homedir(),'Library/Application Support'):process.env.APPDATA;
 need(base&&root===path.join(base,name)&&profile===path.join(root,environment==='production'?'profile':'Aglit AI'+suffix)&&fs.realpathSync(root)===root,'Original CLI startup installation required');
 const rootStat=fs.lstatSync(root);
 need(rootStat.isDirectory()&&!rootStat.isSymbolicLink()&&(process.platform==='win32'||rootStat.uid===process.getuid()&&!(rootStat.mode&0o077)),'Private CLI startup installation required');
 need(typeof executable==='string'&&executable.startsWith(root+path.sep)&&fs.realpathSync(executable)===executable,'Original installed startup executable required');
 if(process.platform==='win32'){
  const powershell=path.join(process.env.SystemRoot||'C:\\Windows','System32/WindowsPowerShell/v1.0/powershell.exe');
  const script='$ErrorActionPreference="Stop";$sid=[Security.Principal.WindowsIdentity]::GetCurrent().User;$a=Get-Acl -LiteralPath $env:AGLIT_STARTUP_ROOT;if(!$a.AreAccessRulesProtected -or $a.GetOwner([Security.Principal.SecurityIdentifier]).Value -ne $sid.Value){throw "Private startup owner required"};foreach($r in $a.GetAccessRules($true,$true,[Security.Principal.SecurityIdentifier])){if($r.AccessControlType -ne "Allow" -or $r.IdentityReference.Value -notin @($sid.Value,"S-1-5-18")){throw "Private startup ACL required"}}';
  execFileSync(powershell,['-NoLogo','-NoProfile','-NonInteractive','-WindowStyle','Hidden','-Command',script],{windowsHide:true,timeout:10000,stdio:'pipe',env:{...process.env,PSModulePath:path.join(path.dirname(powershell),'Modules'),AGLIT_STARTUP_ROOT:root}});
 }
 const installed=privateJson(path.join(root,'installation.json'));
 need(installed.kind==='aglit-computer-use-installation-v1'&&installed.root===root&&installed.profile===profile&&installed.executable===executable&&
  (installed.environment||'production')===environment&&!installed.miniComputerOwnerSha256,'CLI startup installation differs');
 const startup=privateJson(path.join(root,'cli-startup.json'));
 need(startup.kind==='aglit-computer-use-cli-startup-v1'&&startup.launcher===path.join(root,'cli-launcher.cjs')&&typeof startup.nodeExecutable==='string','CLI startup launcher differs');
 for(const file of [startup.launcher,startup.nodeExecutable]){
  const s=fs.lstatSync(file);need(s.isFile()&&!s.isSymbolicLink()&&fs.realpathSync(file)===file&&(process.platform==='win32'||(s.uid===0||s.uid===process.getuid())&&!(s.mode&0o022)),'Original CLI startup executable required');
 }
 return {name,label:'ai.aglit.computer-use'+(environment==='production'?'':'.'+environment),args:[startup.nodeExecutable,startup.launcher,'ui'],installed};
}

function verifiedHistoricalMacStartup(input,old,file){
 // This only recognizes an existing legacy registration for replacement with
 // the current CLI launcher. It never authorizes launching an old runtime.
 if(input.environment!=='production'||old.Label!=='ai.aglit.computer-use'||
    Object.keys(old).sort().join(',')!=='Label,ProgramArguments,RunAtLoad'||
    old.RunAtLoad!==true||!Array.isArray(old.ProgramArguments)||
    old.ProgramArguments.length!==2||old.ProgramArguments[1]!=='--computer-use')return false;
 const executable=old.ProgramArguments[0];
 if(typeof executable!=='string')return false;
 const runtimes=path.join(input.root,'runtimes'),relative=path.relative(runtimes,executable);
 const parts=relative.split(path.sep),match=/^(\d+\.\d+\.\d+)-[A-Za-z0-9]{6}$/.exec(parts[0]||'');
 if(!match||parts.length!==6||parts.slice(1).join('/')!=='runtime/Aglit AI.app/Contents/MacOS/Aglit AI')return false;
 for(const directory of [runtimes,path.join(runtimes,parts[0]),path.join(runtimes,parts[0],'runtime')]){
  const s=fs.lstatSync(directory);
  need(s.isDirectory()&&!s.isSymbolicLink()&&s.uid===process.getuid()&&!(s.mode&0o077)&&
   fs.realpathSync(directory)===directory,'Private historical startup custody required');
 }
 const entry=fs.lstatSync(file),binary=fs.lstatSync(executable);
 need(!(entry.mode&0o077)&&binary.isFile()&&!binary.isSymbolicLink()&&binary.nlink===1&&
  binary.uid===process.getuid()&&!(binary.mode&0o022)&&fs.realpathSync(executable)===executable,
  'Original historical startup executable required');
 const bundle=path.resolve(executable,'../../..');
 execFileSync('/usr/bin/codesign',['--verify','--deep','--strict','--test-requirement',
  '=anchor apple generic and identifier "ai.aglit.desktop" and (certificate leaf[subject.OU] = "JXF6MR68Q8" or certificate leaf[subject.OU] = "8DVJD3J343")',bundle],
  {timeout:120000,stdio:'pipe'});
 const resources=path.join(bundle,'Contents/Resources');
 const packaged=require('./environment.cjs').packageMetadata(resources);
 need(packaged.aglitDesktopEnvironment===undefined&&packaged.version===match[1],
  'Historical Production startup identity differs');
 const metadata=path.join(resources,'app.asar.unpacked/dist-electron/desktop-app/build-info.json');
 const stat=fs.lstatSync(metadata);
 need(stat.isFile()&&!stat.isSymbolicLink()&&stat.nlink===1&&stat.uid===process.getuid()&&
  !(stat.mode&0o022)&&stat.size<=16*1024*1024&&fs.realpathSync(metadata)===metadata,
  'Published historical startup metadata required');
 const info=JSON.parse(fs.readFileSync(metadata,'utf8'));
 need(info.version===match[1]&&/^[a-f0-9]{40}$/.test(info.gitCommit)&&info.dirty===false&&
  info.runtimeMinified===true&&info.computerUseControlVersion===1,
  'Published historical startup build differs');
 const current=privateJson(path.join(input.root,'installation.json'));
 const version=value=>/^\d+\.\d+\.\d+$/.test(value||'')?value.split('.').map(Number):null;
 const before=version(info.version),after=version(current.version);
 need(before&&after&&before.every(Number.isSafeInteger)&&after.every(Number.isSafeInteger)&&
  before.some((value,index)=>value<after[index]&&before.slice(0,index).every((n,i)=>n===after[i])),
  'Only an older retained startup registration may migrate');
 return true;
}

function setStartup(input,enabled,{refreshOnly=false}={}){
 need(typeof refreshOnly==='boolean','Explicit startup refresh policy required');
 need(typeof enabled==='boolean','Explicit startup setting required');
 const plan=startupPlan(input);
 const priorExecutables=[input.executable];
 const previous=path.join(input.root,'installation.previous.json');
 if(fs.existsSync(previous)){
  const p=privateJson(previous);need(p.kind==='aglit-computer-use-installation-v1'&&p.root===input.root&&p.profile===input.profile&&(p.environment||'production')===input.environment&&typeof p.executable==='string'&&p.executable.startsWith(input.root+path.sep),'Previous startup installation differs');priorExecutables.push(p.executable);
 }
 if(process.platform==='win32'){
  const powershell=path.join(process.env.SystemRoot||'C:\\Windows','System32/WindowsPowerShell/v1.0/powershell.exe');
  // The fixed private CLI owns app startup and updating. A runtime that can hand
  // off is started through its own signed GUI exe, which runs the CLI without a
  // console. PowerShell -WindowStyle Hidden still opened a visible Windows
  // Terminal window at sign-in on Windows 11, so it stays only for older runtimes.
  let handoff=false;
  try{handoff=JSON.parse(fs.readFileSync(path.join(path.dirname(input.executable),'resources/app.asar.unpacked/dist-electron/desktop-app/build-info.json'),'utf8')).windowsCliHandoffVersion===1;}catch{/* Older runtime. */}
  need(!/["\0\r\n]/.test(input.executable),'Startup path cannot contain quotes');
  const command=handoff?'"'+input.executable+'" --aglit-cli-startup':'"'+powershell+'" -NoLogo -NoProfile -NonInteractive -WindowStyle Hidden -Command "& '+plan.args.map(ps).join(' ')+'"';
  // A handoff entry for any generation of this installation is ours, including
  // one whose generation an update already removed.
  const regex=value=>value.replace(/[\\^$.*+?()[\]{}|]/g,'\\$&');
  const ownedRuntime='^"'+regex(path.join(input.root,'runtimes')+path.sep)+'\\d+\\.\\d+\\.\\d+-[A-Za-z0-9]{6}\\\\runtime\\\\[^"\\\\]+\\.exe" --aglit-cli-startup$';
  // An entry this CLI wrote for the same launcher is ours even when it named another
  // node.exe (a machine can have several, and each CLI records the one that ran it).
  const ownedPrefix='"'+powershell+'" -NoLogo -NoProfile -NonInteractive -WindowStyle Hidden -Command "& \'';
  const ownedSuffix="' "+plan.args.slice(1).map(ps).join(' ')+'"';
  const script=`$ErrorActionPreference='Stop';$k='HKCU:\\Software\\Microsoft\\Windows\\CurrentVersion\\Run';$n=$env:AGLIT_STARTUP_NAME;$old=$null;$run=[Microsoft.Win32.Registry]::CurrentUser.OpenSubKey('Software\\Microsoft\\Windows\\CurrentVersion\\Run');if($null -ne $run){try{$old=$run.GetValue($n,$null,[Microsoft.Win32.RegistryValueOptions]::DoNotExpandEnvironmentNames)}finally{$run.Dispose()}};if($env:AGLIT_STARTUP_REFRESH -eq '1' -and $null -eq $old){return};$allowed=ConvertFrom-Json $env:AGLIT_STARTUP_ALLOWED;$p=$env:AGLIT_STARTUP_OWNED_PREFIX;$x=$env:AGLIT_STARTUP_OWNED_SUFFIX;$owned=$null -ne $old -and $old.Length -gt $p.Length+$x.Length -and $old.StartsWith($p,[StringComparison]::Ordinal) -and $old.EndsWith($x,[StringComparison]::Ordinal) -and $old.Substring($p.Length,$old.Length-$p.Length-$x.Length) -cmatch '^[A-Za-z]:\\\\[^\'\'\"]+\\\\node\\.exe$';if($null -ne $old -and $old -cmatch $env:AGLIT_STARTUP_OWNED_RUNTIME){$owned=$true};if($null -ne $old -and $old -cne $env:AGLIT_STARTUP_COMMAND -and $old -cnotin $allowed -and -not $owned){throw 'Unrelated startup entry preserved'};if($env:AGLIT_STARTUP_ENABLED -eq '1'){New-Item -Path $k -Force|Out-Null;Set-ItemProperty -LiteralPath $k -Name $n -Value $env:AGLIT_STARTUP_COMMAND}elseif($null -ne $old){Remove-ItemProperty -LiteralPath $k -Name $n}`;
  execFileSync(powershell,['-NoLogo','-NoProfile','-NonInteractive','-WindowStyle','Hidden','-Command',script],{windowsHide:true,timeout:10000,stdio:'pipe',env:{...process.env,PSModulePath:path.join(path.dirname(powershell),'Modules'),AGLIT_STARTUP_NAME:plan.name,AGLIT_STARTUP_COMMAND:command,AGLIT_STARTUP_ALLOWED:JSON.stringify(priorExecutables.map(p=>'"'+p+'" --computer-use')),AGLIT_STARTUP_OWNED_PREFIX:ownedPrefix,AGLIT_STARTUP_OWNED_RUNTIME:ownedRuntime,AGLIT_STARTUP_OWNED_SUFFIX:ownedSuffix,AGLIT_STARTUP_ENABLED:enabled?'1':'0',AGLIT_STARTUP_REFRESH:refreshOnly?'1':'0'}});
  return {enabled,label:plan.name};
 }
 need(process.platform==='darwin','Unsupported CLI startup platform');
 const directory=path.join(os.homedir(),'Library/LaunchAgents'),file=path.join(directory,plan.label+'.plist');
 fs.mkdirSync(directory,{recursive:true,mode:0o755});need(fs.realpathSync(directory)===directory&&!fs.lstatSync(directory).isSymbolicLink(),'Canonical startup directory required');
 if(fs.existsSync(file)){
  const s=fs.lstatSync(file);need(s.isFile()&&!s.isSymbolicLink()&&s.nlink===1&&s.uid===process.getuid()&&s.size<=65536,'Original startup entry required');
  const old=JSON.parse(execFileSync('/usr/bin/plutil',['-convert','json','-o','-',file],{encoding:'utf8',timeout:10000,maxBuffer:65536}));
  need(old.Label===plan.label&&([plan.args,...priorExecutables.map(p=>[p,'--computer-use'])].some(args=>JSON.stringify(old.ProgramArguments)===JSON.stringify(args))||
   verifiedHistoricalMacStartup(input,old,file)),'Unrelated startup entry preserved');
 }else if(!enabled||refreshOnly)return {enabled:false,label:plan.label};
 const target='gui/'+process.getuid()+'/'+plan.label;
 if(!enabled){execFileSync('/bin/launchctl',['disable',target],{timeout:10000,stdio:'pipe'});fs.unlinkSync(file);return {enabled:false,label:plan.label};}
 const source='<?xml version="1.0" encoding="UTF-8"?>\n<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">\n<plist version="1.0"><dict><key>Label</key><string>'+plan.label+'</string><key>ProgramArguments</key><array>'+plan.args.map(a=>'<string>'+xml(a)+'</string>').join('')+'</array><key>RunAtLoad</key><true/></dict></plist>\n';
 const stage=path.join(input.root,'startup-'+crypto.randomUUID()+'.plist');fs.writeFileSync(stage,source,{flag:'wx',mode:0o600});
 try{fs.renameSync(stage,file);}finally{if(fs.existsSync(stage))fs.unlinkSync(stage);}
 if(!refreshOnly)execFileSync('/bin/launchctl',['enable',target],{timeout:10000,stdio:'pipe'});return {enabled:true,label:plan.label};
}
module.exports={startupPlan,setStartup};
