'use strict';
const fs=require('node:fs'),path=require('node:path'),os=require('node:os'),crypto=require('node:crypto');
const {execFileSync}=require('node:child_process');
const environments=require('./environment.cjs');
const need=(value,message)=>{if(!value)throw Error(message);};
const xml=value=>value.replaceAll('&','&amp;').replaceAll('<','&lt;').replaceAll('>','&gt;').replaceAll('"','&quot;').replaceAll("'",'&apos;');
const ps=value=>"'"+value.replaceAll("'","''")+"'";
// Windows paths are case-insensitive: realpath and %APPDATA% may differ only in
// drive-letter or folder casing for the same directory.
const windows=process.platform==='win32';
const fold=value=>windows?value.toLowerCase():value;
const samePath=(a,b)=>typeof a==='string'&&typeof b==='string'&&fold(a)===fold(b);
const inside=(file,root)=>typeof file==='string'&&fold(file).startsWith(fold(root+path.sep));
const shown=value=>value===undefined?'nothing':JSON.stringify(value);
// Every refusal names what it expected and what it found, so a user can act on it.
function expectPath(what,expected,actual){
 need(samePath(actual,expected),`CLI startup ${what} differs: expected ${shown(expected)}, got ${shown(actual)}`);
}
function canonical(what,file){
 const real=fs.realpathSync(file);
 need(samePath(real,file),`CLI startup ${what} must not be a link or alias: ${shown(file)} resolves to ${shown(real)}`);
}
function privateJson(file){
 const s=fs.lstatSync(file);
 need(s.isFile()&&!s.isSymbolicLink()&&s.nlink===1,`CLI startup record ${shown(file)} must be a single regular file`);
 need(s.size<=65536,`CLI startup record ${shown(file)} is ${s.size} bytes; expected at most 65536`);
 canonical('record',file);
 need(windows||s.uid===process.getuid()&&!(s.mode&0o077),`CLI startup record ${shown(file)} must be private to this user (owner ${s.uid}, mode ${(s.mode&0o777).toString(8)})`);
 return JSON.parse(fs.readFileSync(file,'utf8'));
}
// Windows PowerShell alone can take over 10 s to start on a busy or small PC. The old 10 s
// limit failed the startup-entry refresh on a demo VM (2026-12-14).
const WINDOWS_POWERSHELL_TIMEOUT_MS=45000;
// PowerShell prints a thrown message as the first stderr line; surface it instead of the script text.
function runPowerShell(script,env,what){
 const program=path.join(process.env.SystemRoot||'C:\\Windows','System32/WindowsPowerShell/v1.0/powershell.exe');
 try{
  return execFileSync(program,['-NoLogo','-NoProfile','-NonInteractive','-WindowStyle','Hidden','-Command',script],{windowsHide:true,timeout:WINDOWS_POWERSHELL_TIMEOUT_MS,stdio:'pipe',env:{...process.env,PSModulePath:path.join(path.dirname(program),'Modules'),...env}});
 }catch(error){
  const detail=String(error.stderr||'').split(/\r?\n/).map(line=>line.trim()).find(Boolean);
  throw Error(what+': '+(detail||(error.signal?'PowerShell timed out':error.message)));
 }
}
function startupPlan(input){
 const {root,profile,environment,executable}=input;
 need(['production','dev','staging'].includes(environment),`CLI startup environment must be production, dev or staging; got ${shown(environment)}`);
 const suffix=environment==='production'?'':' ('+(environment==='dev'?'Dev':'Staging')+')';
 const name='Aglit Computer Use'+suffix;
 const base=process.platform==='darwin'?path.join(os.homedir(),'Library/Application Support'):windows?process.env.APPDATA||path.join(os.homedir(),'AppData/Roaming'):
  process.platform==='linux'?path.join(os.homedir(),'.config'):null;
 need(base,`CLI startup is supported on macOS, Windows and Linux only; this is ${process.platform}`);
 // Same selection the installer uses (Windows Production lives in its own runtime root).
 expectPath('installation root',environments.installationRoot(base,environment),root);
 expectPath('profile',path.join(root,environment==='production'?'profile':'Aglit AI'+suffix),profile);
 canonical('installation root',root);
 const rootStat=fs.lstatSync(root);
 need(rootStat.isDirectory()&&!rootStat.isSymbolicLink(),`CLI startup installation root ${shown(root)} must be a directory`);
 need(windows||rootStat.uid===process.getuid()&&!(rootStat.mode&0o077),`CLI startup installation root ${shown(root)} must be private to this user (owner ${rootStat.uid}, mode ${(rootStat.mode&0o777).toString(8)})`);
 need(inside(executable,root),`CLI startup executable must be inside ${shown(root)}; got ${shown(executable)}`);
 canonical('executable',executable);
 if(windows){
  const script='$ErrorActionPreference="Stop";$sid=[Security.Principal.WindowsIdentity]::GetCurrent().User;$a=Get-Acl -LiteralPath $env:AGLIT_STARTUP_ROOT;$o=$a.GetOwner([Security.Principal.SecurityIdentifier]).Value;if(!$a.AreAccessRulesProtected){throw "Private startup ACL required: $env:AGLIT_STARTUP_ROOT inherits permissions; expected a protected ACL"};if($o -ne $sid.Value){throw "Private startup owner required: $env:AGLIT_STARTUP_ROOT is owned by $o; expected $($sid.Value). Run: icacls `"$env:AGLIT_STARTUP_ROOT`" /setowner $env:USERNAME /T"};foreach($r in $a.GetAccessRules($true,$true,[Security.Principal.SecurityIdentifier])){if($r.AccessControlType -ne "Allow" -or $r.IdentityReference.Value -notin @($sid.Value,"S-1-5-18")){throw "Private startup ACL required: $env:AGLIT_STARTUP_ROOT grants $($r.AccessControlType) to $($r.IdentityReference.Value); expected only $($sid.Value) and SYSTEM"}}';
  runPowerShell(script,{AGLIT_STARTUP_ROOT:root},'CLI startup installation is not private');
 }
 const installed=privateJson(path.join(root,'installation.json'));
 need(installed.kind==='aglit-computer-use-installation-v1',`CLI startup installation record kind differs: expected "aglit-computer-use-installation-v1", got ${shown(installed.kind)}`);
 expectPath('installation record root',root,installed.root);
 expectPath('installation record profile',profile,installed.profile);
 expectPath('installation record executable',executable,installed.executable);
 need((installed.environment||'production')===environment,`CLI startup installation environment differs: expected ${shown(environment)}, got ${shown(installed.environment||'production')}`);
 need(!installed.miniComputerOwnerSha256,`CLI startup does not manage the mini computer installation at ${shown(root)}`);
 const startup=privateJson(path.join(root,'cli-startup.json'));
 need(startup.kind==='aglit-computer-use-cli-startup-v1',`CLI startup launcher record kind differs: expected "aglit-computer-use-cli-startup-v1", got ${shown(startup.kind)}`);
 expectPath('launcher',path.join(root,'cli-launcher.cjs'),startup.launcher);
 need(typeof startup.nodeExecutable==='string',`CLI startup launcher record names no node executable in ${shown(path.join(root,'cli-startup.json'))}`);
 for(const file of [startup.launcher,startup.nodeExecutable]){
  const s=fs.lstatSync(file);
  need(s.isFile()&&!s.isSymbolicLink(),`CLI startup executable ${shown(file)} must be a regular file`);
  canonical('executable',file);
  need(windows||(s.uid===0||s.uid===process.getuid())&&!(s.mode&0o022),`CLI startup executable ${shown(file)} must not be writable by others (owner ${s.uid}, mode ${(s.mode&0o777).toString(8)})`);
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

// On Windows a missing Run value does not mean the user turned startup off: Task
// Manager and Settings > Startup Apps keep the value and record "off" under
// StartupApproved, which the refresh honours. Iris (2026-12-14) had no value at
// all, because its runtime was set up without the configure step that writes it,
// so after a reboot the Staging runtime never came back. A refresh therefore
// restores the value once the runtime has reported a signed-in account.
function signedIn(root){
 try{const s=privateJson(path.join(root,'last-runtime-status.json'));return s.kind==='aglit-cli-runtime-status-v1'&&typeof s.email==='string'&&s.email.length>0;}
 catch{return false;}
}
function setStartup(input,enabled,{refreshOnly=false}={}){
 need(typeof refreshOnly==='boolean','Explicit startup refresh policy required');
 need(typeof enabled==='boolean','Explicit startup setting required');
 const plan=startupPlan(input);
 const priorExecutables=[input.executable];
 const previous=path.join(input.root,'installation.previous.json');
 if(fs.existsSync(previous)){
  const p=privateJson(previous);
  need(p.kind==='aglit-computer-use-installation-v1'&&(p.environment||'production')===input.environment,`Previous startup installation ${shown(previous)} differs: expected a ${input.environment} installation record, got kind ${shown(p.kind)} environment ${shown(p.environment||'production')}`);
  expectPath('previous installation root',input.root,p.root);expectPath('previous installation profile',input.profile,p.profile);
  need(inside(p.executable,input.root),`Previous startup executable must be inside ${shown(input.root)}; got ${shown(p.executable)}`);priorExecutables.push(p.executable);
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
  // The first installation lived in <root>\runtime. After two upgrades
  // even installation.previous.json can already name a newer generation.
  const flatExecutable=path.join(input.root,'runtime',path.basename(input.executable));
  const allowed=priorExecutables.map(p=>'"'+p+'" --computer-use');
  allowed.push('"'+flatExecutable+'" --aglit-cli-startup');
  const ownedRuntime='^"'+regex(path.join(input.root,'runtimes')+path.sep)+'\\d+\\.\\d+\\.\\d+-[A-Za-z0-9]{6}\\\\runtime\\\\[^"\\\\]+\\.exe" --aglit-cli-startup$';
  // An entry this CLI wrote for the same launcher is ours even when it named another
  // node.exe (a machine can have several, and each CLI records the one that ran it), including
  // the CLI's own versioned copy such as node-22.23.5.exe.
  const ownedPrefix='"'+powershell+'" -NoLogo -NoProfile -NonInteractive -WindowStyle Hidden -Command "& \'';
  const ownedSuffix="' "+plan.args.slice(1).map(ps).join(' ')+'"';
  const script=`$ErrorActionPreference='Stop';$k='HKCU:\\Software\\Microsoft\\Windows\\CurrentVersion\\Run';$n=$env:AGLIT_STARTUP_NAME;$old=$null;$run=[Microsoft.Win32.Registry]::CurrentUser.OpenSubKey('Software\\Microsoft\\Windows\\CurrentVersion\\Run');if($null -ne $run){try{$old=$run.GetValue($n,$null,[Microsoft.Win32.RegistryValueOptions]::DoNotExpandEnvironmentNames)}finally{$run.Dispose()}};if($env:AGLIT_STARTUP_REFRESH -eq '1' -and $null -eq $old){if($env:AGLIT_STARTUP_RESTORE -ne '1'){return};$ap=[Microsoft.Win32.Registry]::CurrentUser.OpenSubKey('Software\\Microsoft\\Windows\\CurrentVersion\\Explorer\\StartupApproved\\Run');if($null -ne $ap){try{$state=$ap.GetValue($n,$null)}finally{$ap.Dispose()};if($state -is [byte[]] -and $state.Length -gt 0 -and ($state[0] -band 1)){return}}};$allowed=ConvertFrom-Json $env:AGLIT_STARTUP_ALLOWED;$p=$env:AGLIT_STARTUP_OWNED_PREFIX;$x=$env:AGLIT_STARTUP_OWNED_SUFFIX;$owned=$null -ne $old -and $old.Length -gt $p.Length+$x.Length -and $old.StartsWith($p,[StringComparison]::Ordinal) -and $old.EndsWith($x,[StringComparison]::Ordinal) -and $old.Substring($p.Length,$old.Length-$p.Length-$x.Length) -cmatch '^[A-Za-z]:\\\\[^\'\'\"]+\\\\node(-[0-9.]+)?\\.exe$';if($null -ne $old -and $old -cmatch $env:AGLIT_STARTUP_OWNED_RUNTIME){$owned=$true};if($null -ne $old -and $old -cne $env:AGLIT_STARTUP_COMMAND -and $old -cnotin $allowed -and -not $owned){throw ('Unrelated startup entry preserved: HKCU Run value '+$n+' is '+$old+'; expected '+$env:AGLIT_STARTUP_COMMAND+'. Remove that value to let aglit manage sign-in startup.')};if($env:AGLIT_STARTUP_ENABLED -eq '1'){New-Item -Path $k -Force|Out-Null;Set-ItemProperty -LiteralPath $k -Name $n -Value $env:AGLIT_STARTUP_COMMAND}elseif($null -ne $old){Remove-ItemProperty -LiteralPath $k -Name $n}`;
  runPowerShell(script,{AGLIT_STARTUP_NAME:plan.name,AGLIT_STARTUP_COMMAND:command,AGLIT_STARTUP_ALLOWED:JSON.stringify(allowed),AGLIT_STARTUP_OWNED_PREFIX:ownedPrefix,AGLIT_STARTUP_OWNED_RUNTIME:ownedRuntime,AGLIT_STARTUP_OWNED_SUFFIX:ownedSuffix,AGLIT_STARTUP_ENABLED:enabled?'1':'0',AGLIT_STARTUP_REFRESH:refreshOnly?'1':'0',AGLIT_STARTUP_RESTORE:refreshOnly&&signedIn(input.root)?'1':'0'},'Windows sign-in startup entry was not updated');
  return {enabled,label:plan.name};
 }
 if(process.platform==='linux')return setLinuxStartup(plan,enabled,refreshOnly);
 need(process.platform==='darwin','Unsupported CLI startup platform');
 const directory=path.join(os.homedir(),'Library/LaunchAgents'),file=path.join(directory,plan.label+'.plist');
 fs.mkdirSync(directory,{recursive:true,mode:0o755});need(!fs.lstatSync(directory).isSymbolicLink(),`Startup directory ${shown(directory)} must not be a link`);canonical('LaunchAgents directory',directory);
 if(fs.existsSync(file)){
  const s=fs.lstatSync(file);need(s.isFile()&&!s.isSymbolicLink()&&s.nlink===1&&s.uid===process.getuid()&&s.size<=65536,`Startup entry ${shown(file)} must be a single regular file owned by this user, at most 65536 bytes (owner ${s.uid}, ${s.size} bytes)`);
  const old=JSON.parse(execFileSync('/usr/bin/plutil',['-convert','json','-o','-',file],{encoding:'utf8',timeout:10000,maxBuffer:65536}));
  need(old.Label===plan.label&&([plan.args,...priorExecutables.map(p=>[p,'--computer-use'])].some(args=>JSON.stringify(old.ProgramArguments)===JSON.stringify(args))||
   verifiedHistoricalMacStartup(input,old,file)),`Unrelated startup entry preserved: ${shown(file)} runs ${shown(old.ProgramArguments)}; expected ${shown(plan.args)}. Remove that file to let aglit manage sign-in startup.`);
 }else if(!enabled||refreshOnly)return {enabled:false,label:plan.label};
 const target='gui/'+process.getuid()+'/'+plan.label;
 if(!enabled){execFileSync('/bin/launchctl',['disable',target],{timeout:10000,stdio:'pipe'});fs.unlinkSync(file);return {enabled:false,label:plan.label};}
 const source='<?xml version="1.0" encoding="UTF-8"?>\n<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">\n<plist version="1.0"><dict><key>Label</key><string>'+plan.label+'</string><key>ProgramArguments</key><array>'+plan.args.map(a=>'<string>'+xml(a)+'</string>').join('')+'</array><key>RunAtLoad</key><true/></dict></plist>\n';
 const stage=path.join(input.root,'startup-'+crypto.randomUUID()+'.plist');fs.writeFileSync(stage,source,{flag:'wx',mode:0o600});
 try{fs.renameSync(stage,file);}finally{if(fs.existsSync(stage))fs.unlinkSync(stage);}
 if(!refreshOnly)execFileSync('/bin/launchctl',['enable',target],{timeout:10000,stdio:'pipe'});return {enabled:true,label:plan.label};
}
// Linux uses an XDG autostart entry: desktop sessions (GNOME, KDE, XFCE...) start it
// at graphical sign-in with DISPLAY set, which the Desktop needs for screen control.
// A systemd --user unit would start before the session exports DISPLAY.
function setLinuxStartup(plan,enabled,refreshOnly){
 const configured=process.env.XDG_CONFIG_HOME;
 const directory=path.join(configured&&path.isAbsolute(configured)?configured:path.join(os.homedir(),'.config'),'autostart');
 const file=path.join(directory,plan.label+'.desktop'),marker='X-Aglit-Startup='+plan.label;
 for(const arg of plan.args)need(!/[\\"`$%\0\r\n]/.test(arg),`Startup path ${shown(arg)} contains characters a desktop entry cannot quote`);
 fs.mkdirSync(directory,{recursive:true,mode:0o755});need(!fs.lstatSync(directory).isSymbolicLink(),`Startup directory ${shown(directory)} must not be a link`);canonical('autostart directory',directory);
 if(fs.existsSync(file)){
  const s=fs.lstatSync(file);need(s.isFile()&&!s.isSymbolicLink()&&s.nlink===1&&s.uid===process.getuid()&&s.size<=65536,`Startup entry ${shown(file)} must be a single regular file owned by this user, at most 65536 bytes (owner ${s.uid}, ${s.size} bytes)`);
  need(fs.readFileSync(file,'utf8').split('\n').includes(marker),`Unrelated startup entry preserved: ${shown(file)} was not written by aglit. Remove that file to let aglit manage sign-in startup.`);
 }else if(!enabled||refreshOnly)return {enabled:false,label:plan.label};
 if(!enabled){fs.unlinkSync(file);return {enabled:false,label:plan.label};}
 const source='[Desktop Entry]\nType=Application\nName='+plan.name+'\nComment=Start Aglit at sign-in\nExec='+plan.args.map(arg=>'"'+arg+'"').join(' ')+
  '\nTerminal=false\nNoDisplay=true\nX-GNOME-Autostart-enabled=true\n'+marker+'\n';
 const stage=path.join(directory,'.'+plan.label+'-'+crypto.randomUUID()+'.desktop');fs.writeFileSync(stage,source,{flag:'wx',mode:0o600});
 try{fs.renameSync(stage,file);}finally{if(fs.existsSync(stage))fs.unlinkSync(stage);}
 return {enabled:true,label:plan.label};
}
module.exports={startupPlan,setStartup};
