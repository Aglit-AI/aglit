'use strict';
const path=require('node:path'),crypto=require('node:crypto');
const hash=value=>crypto.createHash('sha256').update(JSON.stringify(value)).digest('hex');
const need=(value,message)=>{if(!value)throw Error(message);};
// Local native package builds: the Build node, and the Mac Desktop Staging
// workflow that builds the production identity (pnpm run build:production).
const BUILD_COMMANDS=new Set(['build','build:production']);
// Native closure and the original result are separate facts. Recovery never
// invents an exit code, successful build, or authority to replay publication.
async function recoverInterruptedBuild({run,input,attemptDirectory,read,atomic,inspect,now}){
 const command=run.commands.find(value=>value.id===input.commandId),node=run.nodes.find(value=>value.key===input.commandId),attempt=command?.attempts.at(-1);
 need(typeof inspect==='function','Trusted native build closure inspector unavailable');
 need(!run.imported&&!run.historicalOnly&&BUILD_COMMANDS.has(node?.command)&&!node.agent&&command?.status==='interrupted'&&attempt?.kind==='command'&&attempt.id===input.attemptId&&attempt.closureConfirmed!==true,'Original interrupted local build required');
 const directory=attemptDirectory(run,attempt),launchPath=path.join(directory,'launch.json'),receiptPath=path.join(directory,'receipt.json');
 const launch=read(launchPath,null),receipt=read(receiptPath,null);
 need(launch&&receipt&&launch.script===node.command&&launch.runId===run.id&&launch.sourceCommit===run.sourceCommit&&launch.token===attempt.token&&receipt.token===attempt.token&&receipt.closureConfirmed!==true&&receipt.supervisorIdentity?.pid===attempt.supervisorPid,'Original build launch and supervisor receipt required');
 const binding={launch:hash(launch),receipt:hash(receipt)};
 const proof=await inspect({pipelineId:run.pipelineId,runId:run.id,attemptId:attempt.id,sourceCommit:run.sourceCommit,packagePath:run.packagePath,launchPath,receiptPath});
 need(proof&&Object.keys(proof).sort().join(',')==='closed,evidenceSha256,observedAt'&&proof.closed===true&&/^[a-f0-9]{64}$/.test(proof.evidenceSha256||'')&&Math.abs(Date.now()-Date.parse(proof.observedAt))<60000,'Fresh complete native build closure evidence required');
 need(hash(read(launchPath,null))===binding.launch&&hash(read(receiptPath,null))===binding.receipt,'Original build changed during native inspection');
 const record={version:1,kind:'interrupted-build-native-closure',pipelineId:run.pipelineId,runId:run.id,attemptId:attempt.id,sourceCommit:run.sourceCommit,binding,proof};
 atomic(path.join(directory,'native-build-closure.json'),record);
 attempt.closureConfirmed=true;attempt.nativeClosureProofSha256=hash(record);attempt.nativeClosedAt=now();
 attempt.error='Original build outcome unknown; native closure verified by explicit maintenance';
 // Keep interrupted status and the original missing result. Normal controls may
// now retire/retry this build; they still cannot replay an uncertain deploy.
 return run;
}
// Any local command (a deploy included) whose supervisor was lost to a machine
// restart: nothing of it can still be running, so its closure is a fact even
// though its outcome is not. Confirm the closure only. The step stays
// interrupted, is never replayed here, and stops holding its lane, so a newer
// commit or a deliberate retry can proceed. `lost` is the restart proof
// (supervisorLostToRestart); a supervisor that may be alive is refused.
async function recoverCommandLostToRestart({run,input,attemptDirectory,read,atomic,lost,now}){
 const command=run.commands.find(value=>value.id===input.commandId),node=run.nodes.find(value=>value.key===input.commandId),attempt=command?.attempts.at(-1);
 need(typeof lost==='function','Trusted restart proof unavailable');
 need(!run.imported&&!run.historicalOnly&&node&&!node.agent&&['running','interrupted'].includes(command?.status)&&attempt?.kind==='command'&&attempt.id===input.attemptId&&attempt.closureConfirmed!==true,'Original unclosed local command required');
 const directory=attemptDirectory(run,attempt),launchPath=path.join(directory,'launch.json'),receiptPath=path.join(directory,'receipt.json');
 const launch=read(launchPath,null),receipt=read(receiptPath,null),identity=receipt?.supervisorIdentity;
 const interruptedAt=receipt?.status==='interrupted'&&typeof receipt.completedAt==='string'?Date.parse(receipt.completedAt):NaN;
 const running=receipt?.status==='running'&&receipt.closureConfirmed!==true&&receipt.completedAt===undefined;
 // A supervisor may have recorded an interruption before it could prove that its child exited.
 const interrupted=receipt?.status==='interrupted'&&receipt.closureConfirmed===false&&Number.isFinite(interruptedAt);
 // Shell stages launch as script 'exec', so the launch is bound by token, run and commit.
 need(launch&&receipt&&launch.runId===run.id&&launch.sourceCommit===run.sourceCommit&&launch.token===attempt.token&&receipt.token===attempt.token&&
  (running||interrupted)&&identity&&identity.pid===receipt.supervisorPid,'Original unclosed command launch and supervisor receipt required');
 const binding={launch:hash(launch),receipt:hash(receipt)};
 const proof=lost(identity);
 const bootTime=typeof proof?.bootTime==='string'?Date.parse(proof.bootTime):NaN;
 need(Number.isFinite(bootTime)&&(!interrupted||interruptedAt<bootTime),'Supervisor was not provably lost to a restart');
 need(hash(read(launchPath,null))===binding.launch&&hash(read(receiptPath,null))===binding.receipt,'Original command changed during restart inspection');
 const record={version:1,kind:'command-lost-to-restart-native-closure',pipelineId:run.pipelineId,runId:run.id,attemptId:attempt.id,sourceCommit:run.sourceCommit,binding,supervisor:{pid:identity.pid,birth:identity.birth},bootTime:proof.bootTime,observedAt:now()};
 atomic(path.join(directory,'native-restart-closure.json'),record);
 command.status=attempt.status='interrupted';attempt.closureConfirmed=true;attempt.nativeClosureProofSha256=hash(record);attempt.nativeClosedAt=now();attempt.completedAt??=now();
 attempt.error=interrupted
  ?'This computer restarted at '+proof.bootTime+' after the command was interrupted. Native closure was verified. The original outcome remains unknown.'
  :'This computer restarted at '+proof.bootTime+' while the command was running; the original outcome is unknown and it was not replayed';
 return run;
}
module.exports={recoverInterruptedBuild,recoverCommandLostToRestart,BUILD_COMMANDS};
