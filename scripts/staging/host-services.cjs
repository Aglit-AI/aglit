'use strict';
// Staging host service supervision. macOS runs each Staging service as a launchd
// LaunchAgent in the signed-in user's gui domain; Linux (including Ubuntu under WSL2)
// runs it as a systemd user unit with lingering enabled, so it starts at boot without
// a login. Both keep the same labels: ai.aglit.staging.api.<slot>, ai.aglit.staging.tls-gateway.
const fs=require('node:fs'),path=require('node:path'),os=require('node:os');
const {execFileSync,spawnSync}=require('node:child_process');
const {hostHardwareUuid,stagingServiceAbsent}=require('./transfer-custody.cjs');

const darwin=process.platform==='darwin';
if(!darwin&&process.platform!=='linux')throw Error('Staging host requires macOS or Linux');
const sleep=ms=>new Promise(resolve=>setTimeout(resolve,ms));
const lsof=darwin?'/usr/sbin/lsof':'/usr/bin/lsof';
const unitDirectory=path.join(os.homedir(),'.config/systemd/user');
const systemdEnv=()=>({...process.env,XDG_RUNTIME_DIR:process.env.XDG_RUNTIME_DIR||'/run/user/'+process.getuid()});
function launchctl(args){return execFileSync('/bin/launchctl',args,{stdio:'pipe',timeout:15000});}
function systemctl(args,options={}){
 return execFileSync('/usr/bin/systemctl',['--user',...args],{encoding:'utf8',stdio:'pipe',timeout:30000,env:systemdEnv(),...options});
}
const unitName=label=>label+'.service';
const domain=()=>darwin?`gui/${process.getuid()}`:'systemd-user';

function definitionPath(label){
 return darwin?path.join(os.homedir(),'Library/LaunchAgents',label+'.plist'):path.join(unitDirectory,unitName(label));
}
function isLoaded(label){
 if(darwin){
  try{launchctl(['print',domain()+'/'+label]);return true;}
  catch(error){if(error.status===113)return false;throw error;}
 }
 return !stagingServiceAbsent(label);
}
// undefined: not loaded; null: loaded without a running process; otherwise its pid.
function pid(label){
 if(!isLoaded(label))return undefined;
 if(darwin){
  const match=/^\tpid = ([1-9]\d*)$/m.exec(launchctl(['print',domain()+'/'+label]).toString('utf8'));
  return match?Number(match[1]):null;
 }
 const value=Number(systemctl(['show','-p','MainPID','--value',unitName(label)]).trim());
 return value>0?value:null;
}
// Text that names the service's running program and arguments.
function describe(label){
 return darwin?launchctl(['print',domain()+'/'+label]).toString('utf8')
  :systemctl(['show','-p','ExecStart','--value',unitName(label)]);
}
async function unload(label,{timeoutMs=12000,closed=()=>true}={}){
 if(darwin)launchctl(['bootout',domain()+'/'+label]);
 else systemctl(['stop',unitName(label)],{timeout:Math.max(30000,timeoutMs)});
 // bootout can return while launchd is still waiting for the old process; a stop
 // job can leave KillMode=mixed children briefly. Wait for both to be gone.
 const deadline=Date.now()+timeoutMs;
 while(isLoaded(label)||!closed()){
  if(Date.now()>=deadline)throw Error('Staging service removal not confirmed: '+label);
  await sleep(200);
 }
}
function quoteArgument(value){
 const text=String(value);
 if(/[\x00-\x1f]/.test(text))throw Error('Staging service argument contains a control character');
 return '"'+text.replaceAll('\\','\\\\').replaceAll('"','\\"').replaceAll('%','%%').replaceAll('$','$$')+'"';
}
// A systemd unit with launchd's semantics: restart 'always' (KeepAlive true) or only
// after a failure (KeepAlive SuccessfulExit false); runAtLoad enables it at boot.
function unit(label,{args,restart,runAtLoad,throttleSeconds=10,exitTimeoutSeconds,stdout,stderr}){
 if(!['always','on-failure'].includes(restart))throw Error('Staging service restart policy required');
 return ['[Unit]','Description='+label,'StartLimitIntervalSec=0','',
  '[Service]','Type=simple','ExecStart='+args.map(quoteArgument).join(' '),'Restart='+restart,'RestartSec='+throttleSeconds,
  ...(exitTimeoutSeconds?['TimeoutStopSec='+exitTimeoutSeconds,'KillMode=mixed']:[]),
  'StandardOutput=append:'+stdout,'StandardError=append:'+stderr,'',
  ...(runAtLoad?['[Install]','WantedBy=default.target','']:[])].join('\n');
}
const enabledAtBoot=text=>/^WantedBy=default\.target$/m.test(text);
function writeDefinition(file,contents){
 fs.mkdirSync(path.dirname(file),{recursive:true,mode:0o700});
 const temporary=file+'.'+process.pid+'.next';
 const fd=fs.openSync(temporary,'wx',0o600);
 try{
  try{fs.writeFileSync(fd,contents);fs.fsyncSync(fd);}finally{fs.closeSync(fd);}
  if(darwin)execFileSync('/usr/bin/plutil',['-lint',temporary],{stdio:'pipe',timeout:5000});
  fs.renameSync(temporary,file);
 }finally{if(fs.existsSync(temporary))fs.unlinkSync(temporary);}
 if(!darwin){
  // Reload so the next start uses these arguments, and match boot start to the unit.
  const name=path.basename(file);
  systemctl(['daemon-reload']);
  systemctl([enabledAtBoot(contents)?'enable':'disable',name]);
 }
}
function removeDefinition(file){
 if(!fs.existsSync(file))return;
 if(!darwin){try{systemctl(['disable',path.basename(file)]);}catch{/* already gone */}}
 fs.unlinkSync(file);
 if(!darwin)systemctl(['daemon-reload']);
}
// Start a service from its definition file (launchd bootstrap reads the current plist;
// kickstart would reuse launchd's old ProgramArguments).
function start(label){
 const file=definitionPath(label);
 if(darwin){launchctl(['bootstrap',domain(),file]);return;}
 systemctl(['daemon-reload']);
 systemctl(['start',unitName(label)]);
}
function definitionLabel(file){
 if(darwin)return execFileSync('/usr/libexec/PlistBuddy',['-c','Print :Label',file],{encoding:'utf8',timeout:5000}).trim();
 const labels=[...fs.readFileSync(file,'utf8').matchAll(/^Description=(.*)$/gm)];
 return labels.length===1?labels[0][1]:null;
}
// True when nothing listens on the port (lsof exits 1 with no output).
function portClosed(port){
 try{return !execFileSync(lsof,['-nP','-a','-iTCP:'+port,'-sTCP:LISTEN','-t'],{encoding:'utf8',timeout:5000}).trim();}
 catch(error){if(error.status===1)return true;if(error.code==='ETIMEDOUT')return false;throw error;}
}
function openHandles(directory){return spawnSync(lsof,['-nP','-t','+D',directory],{encoding:'utf8',timeout:5000});}
function memory(){
 if(darwin){
  let swapUsedMb=0,swapTotalMb=0,memoryFreePercent=null;
  try{const s=execFileSync('/usr/sbin/sysctl',['-n','vm.swapusage'],{encoding:'utf8',timeout:5000});swapTotalMb=Math.round(+(s.match(/total = ([\d.]+)M/)||[])[1]||0);swapUsedMb=Math.round(+(s.match(/used = ([\d.]+)M/)||[])[1]||0);}catch{}
  try{memoryFreePercent=Number(execFileSync('/usr/sbin/sysctl',['-n','kern.memorystatus_level'],{encoding:'utf8',timeout:5000}).trim());}catch{}
  return {swapUsedMb,swapTotalMb,memoryFreePercent};
 }
 const info={};
 for(const line of fs.readFileSync('/proc/meminfo','utf8').split('\n')){const m=/^(\w+):\s+(\d+) kB/.exec(line);if(m)info[m[1]]=Number(m[2]);}
 return {swapTotalMb:Math.round((info.SwapTotal||0)/1024),swapUsedMb:Math.round(((info.SwapTotal||0)-(info.SwapFree||0))/1024),
  memoryFreePercent:info.MemTotal?Math.round(100*(info.MemAvailable||0)/info.MemTotal):null};
}
// Running service labels that match the pattern (development agents on the Staging host).
function runningLabels(pattern){
 if(darwin)return launchctl(['list']).toString('utf8').split('\n').map(l=>l.trim().split(/\s+/))
  .filter(c=>c.length===3&&c[0]!=='-'&&pattern.test(c[2])).map(c=>c[2]);
 return systemctl(['list-units','--type=service','--state=running','--plain','--no-legend'])
  .split('\n').map(l=>l.trim().split(/\s+/)[0]).filter(Boolean).map(n=>n.replace(/\.service$/,'')).filter(l=>pattern.test(l));
}
module.exports={darwin,domain,definitionPath,isLoaded,pid,describe,unload,unit,writeDefinition,removeDefinition,start,
 definitionLabel,portClosed,openHandles,memory,runningLabels,hardwareUuid:hostHardwareUuid,lsof};
