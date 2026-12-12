'use strict';
const fs=require('node:fs'),path=require('node:path');
const uuid=/^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/;
const maxAdmissions=32;

function privateDirectory(dir){
  const stat=fs.lstatSync(dir);
  return stat.isDirectory()&&stat.uid===process.getuid()&&(stat.mode&0o077)===0;
}

// Old workers rotated the token on admission 33 before rejecting it. The
// unmatched token alone proves nothing. Require every prior launch and its
// corresponding pre-execution refusal, including the last selected directory.
function closedCapacityHistory(row,stateRoot,read,{restoring=false,releasing=false}={}){
  if(row?.kind!=='command'||row.admissions!==maxAdmissions+1||!uuid.test(row.id)||
     !uuid.test(row.token)||row.repair||row.repairNativeReceipt||row.task||row.hostExecution||
     !row.parentCustodyReference||row.result!==undefined)return false;
  if(releasing){
    if(row.status!=='failed'||row.executionStarted!==false||row.closureConfirmed!==true||
       row.custodyReleasePending!==true||!Number.isFinite(Date.parse(row.completedAt)))return false;
  }else if(row.status!=='interrupted'||row.reason!=='Native receipt ownership differs'||
           row.closureConfirmed!==false||row.custodyReleasePending)return false;
  const base=path.join(stateRoot,'external','commands',row.id);
  try{
    if(fs.realpathSync(base)!==base)return false;
    if(restoring&&(!privateDirectory(base)||!privateDirectory(path.dirname(base))))return false;
    const attempts=fs.readdirSync(base,{withFileTypes:true});
    if(attempts.length!==maxAdmissions)return false;
    const tokens=new Set([row.token]);
    let found=false;
    for(const entry of attempts){
      if(!entry.isDirectory()||!uuid.test(entry.name))return false;
      const dir=path.join(base,entry.name);
      if(restoring&&(!privateDirectory(dir)||fs.readdirSync(dir).some(name=>
        !['launch.json','receipt.json','log.json'].includes(name))))return false;
      const file=path.join(dir,'receipt.json'),launchFile=path.join(dir,'launch.json');
      if(!fs.lstatSync(file).isFile()||!fs.lstatSync(launchFile).isFile())return false;
      const launch=read(launchFile,null),receipt=read(file,null);
      if(!launch||!receipt||!uuid.test(launch.token)||tokens.has(launch.token)||
         launch.token!==receipt.token||launch.receiptPath!==file||launch.script!==row.command||
         launch.sourceCommit!==row.sourceCommit||launch.configRevision!==row.configRevision||
         launch.runId!==row.runId||launch.stateDirectory!==stateRoot||
         receipt.status!=='waiting'||receipt.exitCode!==75||receipt.result!==undefined||
         receipt.capacityReason!=='low-space'||receipt.executionStarted!==false||
         receipt.closureConfirmed!==true||receipt.workspaceRelease!=='released'||
         !(Date.parse(receipt.completedAt)>=Date.parse(receipt.startedAt)))return false;
      if(restoring&&(launch.shellCommand!==undefined||!row.repairContext?.buildDirectory||
         launch.cwd!==path.join(row.repairContext.buildDirectory,row.packagePath)||
         launch.cwd!==row.repairContext.cwd||launch.buildDirectory!==row.repairContext.buildDirectory))return false;
      tokens.add(launch.token);
      if(dir===row.attemptDirectory)found=true;
    }
    return found;
  }catch{return false;}
}
module.exports={maxAdmissions,closedCapacityHistory};
