'use strict';
const fs=require('node:fs'),crypto=require('node:crypto'),{execFileSync}=require('node:child_process');
const {nativeProcessIdentity}=require('../scripts/package-cd-dispatcher.cjs');
const sha=value=>crypto.createHash('sha256').update(typeof value==='string'||Buffer.isBuffer(value)?value:JSON.stringify(value)).digest('hex');
const LSTART=/^[A-Za-z]{3} [A-Za-z]{3}\s+\d{1,2} \d{2}:\d{2}:\d{2} \d{4}$/;

// Current OS boot instant in ms, or null when it cannot be read natively.
function currentBootTime(){
  try{
    if(process.platform==='darwin'){
      const value=execFileSync('/usr/sbin/sysctl',['-n','kern.boottime'],{encoding:'utf8',timeout:3000,maxBuffer:1024,stdio:['ignore','pipe','ignore']}).trim();
      const match=/^\{ sec = (\d+), usec = \d+ \}/.exec(value),boot=match&&Number(match[1])*1000;
      return Number.isSafeInteger(boot)&&boot>0&&boot<=Date.now()?boot:null;
    }
    if(process.platform==='linux'){
      const match=/^btime (\d+)$/m.exec(fs.readFileSync('/proc/stat','utf8')),boot=match&&Number(match[1])*1000;
      return Number.isSafeInteger(boot)&&boot>0&&boot<=Date.now()?boot:null;
    }
  }catch{/* Unknown boot time is never guessed. */}
  return null;
}
function birthTime(birth){
  if(typeof birth!=='string'||birth.length>96)return NaN;
  if(LSTART.test(birth)||/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d+Z$/.test(birth))return Date.parse(birth);
  return NaN;
}
// ESRCH is the only positive "no such process" answer; EPERM means it exists.
function processExists(pid){try{process.kill(pid,0);return true;}catch(error){return error.code!=='ESRCH';}}

/**
 * Trusted native closure inspector for an interrupted local build. It proves the
 * recorded supervisor occurrence is gone, never that the build succeeded:
 *  - the supervisor was born before the current OS boot, or
 *  - its pid no longer exists, or now belongs to a different process birth.
 * Anything it cannot prove returns closed:false and recovery refuses.
 */
async function inspectInterruptedBuildClosure(input){
  const observedAt=new Date().toISOString();
  const launchBytes=fs.readFileSync(input.launchPath),receiptBytes=fs.readFileSync(input.receiptPath);
  const receipt=JSON.parse(receiptBytes),recorded=receipt?.supervisorIdentity;
  const evidence={version:1,pipelineId:input.pipelineId,runId:input.runId,attemptId:input.attemptId,sourceCommit:input.sourceCommit,
    launchSha256:sha(launchBytes),receiptSha256:sha(receiptBytes),platform:process.platform,observedAt,supervisor:recorded??null};
  const refuse=reason=>({closed:false,evidenceSha256:sha({...evidence,refused:reason}),observedAt});
  if(!recorded||!Number.isSafeInteger(recorded.pid)||recorded.pid<=1||recorded.pid===process.pid||recorded.pid!==receipt.supervisorPid)return refuse('supervisor identity');
  const recordedBirth=birthTime(recorded.birth);
  const boot=currentBootTime();
  if(Number.isFinite(recordedBirth)&&boot!==null&&recordedBirth+1000<boot)
    return {closed:true,evidenceSha256:sha({...evidence,method:'prior-boot',bootTime:new Date(boot).toISOString()}),observedAt};
  if(!processExists(recorded.pid))
    return {closed:true,evidenceSha256:sha({...evidence,method:'pid-exited'}),observedAt};
  const actual=nativeProcessIdentity(recorded.pid);
  // Both births must be native observations; an unknown birth proves nothing.
  if(typeof recorded.birth==='string'&&recorded.birth&&typeof actual.birth==='string'&&actual.birth&&actual.birth!==recorded.birth)
    return {closed:true,evidenceSha256:sha({...evidence,method:'pid-reused',currentBirth:actual.birth}),observedAt};
  return refuse('supervisor may be alive');
}
// Boot instant for the restart proof below. Windows has no boot-time file to read,
// so it is derived from the kernel uptime and given a wide margin by the caller.
function restartBootTime(){
  if(process.platform!=='win32')return currentBootTime();
  try{
    const uptime=require('node:os').uptime(),boot=Date.now()-Math.round(uptime*1000);
    return Number.isFinite(uptime)&&uptime>0&&Number.isSafeInteger(boot)&&boot>0?boot:null;
  }catch{return null;}
}
/**
 * Proves a recorded supervisor occurrence was lost to a machine restart. BOTH
 * facts are required, so a live process is never reported lost:
 *  - its recorded birth predates the current OS boot (1 s margin; 2 min on
 *    Windows, where boot is derived from uptime), and
 *  - its pid no longer exists, or now belongs to a different native birth.
 * Returns {bootTime} or null. Unknown boot time, unknown birth, an unreadable
 * process table and every other doubt return null.
 */
function supervisorLostToRestart(recorded){
  try{
    if(!recorded||typeof recorded!=='object'||!Number.isSafeInteger(recorded.pid)||recorded.pid<=1||recorded.pid===process.pid||recorded.pid===process.ppid)return null;
    const born=birthTime(recorded.birth),boot=restartBootTime();
    if(!Number.isFinite(born)||boot===null||born+(process.platform==='win32'?120000:1000)>=boot)return null;
    if(process.platform==='win32'){
      const qualified=value=>typeof value==='string'&&/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{6}0Z$/.test(value);
      const actual=require('./windows-process-native.cjs').processInfo(recorded.pid);
      if(actual.alive!==false&&!(actual.alive===true&&qualified(actual.birth)&&qualified(recorded.birth)&&actual.birth!==recorded.birth))return null;
    }else if(processExists(recorded.pid)){
      const actual=nativeProcessIdentity(recorded.pid);
      if(typeof actual.birth!=='string'||!actual.birth||actual.birth===recorded.birth)return null;
    }
    return {bootTime:new Date(boot).toISOString()};
  }catch{return null;}
}
/**
 * Proves this computer booted after an instant (2 min margin on Windows), so no
 * process alive at that instant can still be running. Returns {bootTime} or null.
 */
function bootedAfter(instant){
  try{
    const boot=restartBootTime();
    if(!Number.isFinite(instant)||boot===null||instant+(process.platform==='win32'?120000:1000)>=boot)return null;
    return {bootTime:new Date(boot).toISOString()};
  }catch{return null;}
}
module.exports={inspectInterruptedBuildClosure,currentBootTime,supervisorLostToRestart,bootedAfter};
