'use strict';
// Native proof only. This module has no central client or settlement authority.
const fs=require('node:fs'),path=require('node:path'),{execFileSync}=require('node:child_process');
const files=require('./package-receipt-files.cjs'),contract=require('./github-package-contract.cjs');
const schema=require('./package-publication-windows-recovery.schema.json'),retirement=require('./package-publication-windows-retirement.schema.json');
const FENCE='1f3a05870f48d1e6990ef3add936e2b852d4618a1583efff28f69e64d910b67b';
const need=v=>{if(!v)throw Error('package-publication-windows-recovery-denied');},json=v=>Buffer.from(JSON.stringify(v)+'\n');
const same=(a,b)=>JSON.stringify(a)===JSON.stringify(b);
function birth(value){need(typeof value==='string'&&/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{7}Z$/.test(value));const at=Date.parse(value);need(Number.isFinite(at));return((BigInt(at)+11644473600000n)*10000n+BigInt(value.slice(23,27))).toString();}
function assertCustodyParent(gate,authority,toolingRoot){
 need(process.platform==='win32'&&process.arch==='x64'&&gate&&Object.keys(gate).sort().join(',')==='authority,kind,parentBirthFileTime,parentPid,toolingRoot'&&gate.kind==='aglit-windows-publication-recovery-custody-v1'&&gate.authority===authority&&gate.toolingRoot===toolingRoot&&gate.parentPid===process.ppid&&Number.isSafeInteger(gate.parentPid)&&gate.parentPid>1&&typeof gate.parentBirthFileTime==='string'&&/^[0-9]{1,19}$/.test(gate.parentBirthFileTime));
 const script=path.join(toolingRoot,'scripts/deploy/package-publication-windows-recovery-custody.ps1');
 // Native protected-file admission precedes trusting the launcher's fixed code.
 require('./customer-controller-windows-custody.cjs').heldBytes(script,131072);
 const ps=String.raw`$ErrorActionPreference='Stop';$r=[Console]::In.ReadToEnd()|ConvertFrom-Json;Add-Type -TypeDefinition @'
using System;using System.Text;using System.Runtime.InteropServices;using Microsoft.Win32.SafeHandles;
public static class RecoveryParent {
 [DefaultDllImportSearchPaths(DllImportSearchPath.System32)][DllImport("kernel32.dll",SetLastError=true)]static extern SafeFileHandle OpenProcess(uint a,bool b,int p);
 [DefaultDllImportSearchPaths(DllImportSearchPath.System32)][DllImport("kernel32.dll",SetLastError=true)]static extern bool GetProcessTimes(SafeFileHandle h,out long c,out long e,out long k,out long u);
 [DefaultDllImportSearchPaths(DllImportSearchPath.System32)][DllImport("kernel32.dll",CharSet=CharSet.Unicode,SetLastError=true)]static extern bool QueryFullProcessImageName(SafeFileHandle h,uint f,StringBuilder b,ref uint n);
 [DefaultDllImportSearchPaths(DllImportSearchPath.System32)][DllImport("shell32.dll",CharSet=CharSet.Unicode,SetLastError=true)]static extern IntPtr CommandLineToArgvW(string s,out int n);
 [DefaultDllImportSearchPaths(DllImportSearchPath.System32)][DllImport("kernel32.dll")]static extern IntPtr LocalFree(IntPtr p);
 public static bool Same(int pid,string birth){using(var h=OpenProcess(0x1000,false,pid)){long c,e,k,u;if(h.IsInvalid||!GetProcessTimes(h,out c,out e,out k,out u)||c.ToString()!=birth||e!=0)return false;var b=new StringBuilder(32768);uint n=32768;return QueryFullProcessImageName(h,0,b,ref n)&&String.Equals(b.ToString(),@"C:\Windows\System32\WindowsPowerShell\v1.0\powershell.exe",StringComparison.OrdinalIgnoreCase);}}
 public static string[] Args(string s){int n;IntPtr p=CommandLineToArgvW(s,out n);if(p==IntPtr.Zero||n!=6)throw new InvalidOperationException("args");try{var a=new string[n];for(int i=0;i<n;i++)a[i]=Marshal.PtrToStringUni(Marshal.ReadIntPtr(p,i*IntPtr.Size));return a;}finally{LocalFree(p);}}
}
'@;if(![RecoveryParent]::Same($r.pid,$r.birth)){throw 'parent'};$row=Get-CimInstance Win32_Process -Filter ('ProcessId='+$r.pid) -OperationTimeoutSec 5;$parentArgs=[RecoveryParent]::Args($row.CommandLine);if($parentArgs[1]-cne'-NoLogo'-or$parentArgs[2]-cne'-NoProfile'-or$parentArgs[3]-cne'-NonInteractive'-or$parentArgs[4]-cne'-File'-or$parentArgs[5]-ine$r.script){throw 'parent-args'};[Console]::Write('true')`;
 const text=execFileSync('C:\\Windows\\System32\\WindowsPowerShell\\v1.0\\powershell.exe',['-NoLogo','-NoProfile','-NonInteractive','-Command',ps],{input:json({pid:gate.parentPid,birth:gate.parentBirthFileTime,script}),encoding:'utf8',timeout:15000,maxBuffer:4096,windowsHide:true,stdio:['pipe','pipe','pipe'],env:{SystemRoot:'C:\\Windows',WINDIR:'C:\\Windows',PATH:'C:\\Windows\\System32',TEMP:process.env.TEMP,TMP:process.env.TMP}});need(text==='true');
}
function prepare({owner,input,terminalStage,read,children,completionSha256,githubExecutable,retainedTooling=false}){
 need(process.platform==='win32'&&process.arch==='x64');
 const profile=terminalStage.windowsRetirement?.profile;need(contract.fields(profile,retirement.$defs.profile)&&profile.ownerPid===terminalStage.owner?.pid&&profile.ownerImage.toLowerCase()===process.execPath.toLowerCase());
 need(terminalStage.sourceRoot===input.sourceRoot&&(retainedTooling?/^[a-f0-9]{40}$/.test(terminalStage.sourceRevision):terminalStage.sourceRevision===input.source)&&terminalStage.requestedSource===input.source&&terminalStage.id===input.operationId&&terminalStage.workspace===path.dirname(owner.input)&&terminalStage.platform==='win'&&terminalStage.packageName==='desktop-app'&&terminalStage.releaseVersion===input.version&&terminalStage.state==='cleaned'&&terminalStage.device===null&&terminalStage.owner.uid===null&&terminalStage.owner.birth===null);
 need(terminalStage.tooling?.['package-publication-windows-owner.ps1']===FENCE);
 if(retainedTooling){
  // Retained package source and the original reviewed publication tooling are
  // distinct frozen identities. Prove the original tooling from Git; never
  // rewrite the historical capsule to make it match the new repair tooling.
  const git=args=>execFileSync('git',['--no-optional-locks','-C',input.sourceRoot,...args],{timeout:15000,maxBuffer:2097152,stdio:['ignore','pipe','ignore'],env:{...process.env,GIT_OPTIONAL_LOCKS:'0',GIT_NO_LAZY_FETCH:'1',GIT_NO_REPLACE_OBJECTS:'1',GIT_TERMINAL_PROMPT:'0'}});
  const head=git(['rev-parse','HEAD']).toString('utf8').trim();need(/^[a-f0-9]{40}$/.test(head));git(['merge-base','--is-ancestor',terminalStage.sourceRevision,head]);
  const rows=Object.entries(terminalStage.tooling);need(rows.length>0&&rows.length<=64);
  for(const [name,sha]of rows){need(/^[A-Za-z0-9-]+\.(?:cjs|(?:schema\.)?json|ps1|py|md)$/.test(name)&&/^[a-f0-9]{64}$/.test(sha));need(files.hash(git(['show',terminalStage.sourceRevision+':scripts/deploy/'+name]))===sha);}
 }

 // The exact reviewed wrapper creates an unnamed, non-inheritable job with
 // KILL_ON_JOB_CLOSE, no breakaway, and assigns the child before recording its
 // intent and opening its stdin gate. A different fence needs a fresh review.
 const custody=require('./customer-controller-windows-custody.cjs');
 const fence=custody.heldBytes(path.join(input.sourceRoot,'scripts/deploy/package-publication-windows-owner.ps1'),131072);need(files.hash(fence)===FENCE);
 const completion=read(path.join(path.dirname(input.stageEvidence),'completion.json'));
 need(completionSha256===terminalStage.completionSha256&&completion.kind==='aglit-package-publication-stage-complete-v1'&&completion.id===input.operationId&&completion.policy==='closed-original-windows-copy-v1'&&completion.terminalCopyRetirement===true&&completion.originalFilesVerified===3&&completion.originalBuildRetained===true&&completion.nativeStageReferenceClosureVerified===true&&completion.nativeDescendantClosureVerified===false);
 const closedAt=Date.parse(completion.completedAt);need(Number.isFinite(closedAt)&&closedAt>=owner.createdAt&&closedAt<=Date.now());
 const before={...terminalStage};delete before.completionSha256;
 need(['attention','cleanup-deferred'].some(state=>files.hash(json({...before,state}))===completion.originalOperationSha256));
 const pending={...before,state:'publication-pending',nativeChildren:before.nativeChildren.slice(0,-1)};delete pending.cleanupReason;
 need(files.hash(json(pending))===input.stageEvidenceSha256);
 const rows=terminalStage.nativeChildren;need(Array.isArray(rows)&&rows.length===1&&rows[0].pid===owner.owner.pid&&Number.isSafeInteger(rows[0].status)&&rows[0].status>0&&rows[0].status<=255&&rows[0].signal===null&&rows[0].error===false&&rows[0].isolatedProcessGroup===false&&rows[0].groupAbsent===false);
 need(Array.isArray(children)&&children.length===2);
 const occurrences=[{pid:profile.ownerPid,birth:profile.ownerBirth},{pid:owner.owner.pid,birth:birth(owner.owner.birth)}];
 for(const child of children){need(child.kind==='aglit-native-package-publication-child-v1'&&child.ownerPid===owner.owner.pid&&child.platform==='win32'&&child.group===null&&Number.isSafeInteger(child.writerPid)&&child.writerPid>1&&Number.isSafeInteger(child.nativeOwnerPid)&&child.nativeOwnerPid>1);occurrences.push({pid:child.writerPid,birth:birth(child.writerBirth)},{pid:child.nativeOwnerPid,birth:birth(child.nativeOwnerBirth)});}
 need(new Set(occurrences.map(row=>row.pid)).size===occurrences.length);
 const request={hardwareUuid:profile.hardwareUuid,sid:profile.ownerSid,node:profile.ownerImage,nodeSha256:profile.ownerImageSha256,sourceRoot:input.sourceRoot,sourceIdentity:profile.sourceIdentity,sourceSecurity:profile.sourceSecurity,requesterPid:process.pid,occurrences};
 need(contract.fields(request,schema));
 const ps=path.join(__dirname,'package-publication-windows-recovery.ps1'),heldPs=custody.heldBytes(ps,131072);
 need(typeof githubExecutable==='string'&&path.isAbsolute(githubExecutable)&&/\.exe$/i.test(githubExecutable));
 const selector=()=>{const st=fs.lstatSync(githubExecutable,{bigint:true});need(st.isFile()||st.isSymbolicLink());return JSON.stringify({stamp:[st.dev,st.ino,st.size,st.mtimeNs,st.ctimeNs].map(String),target:fs.realpathSync(githubExecutable)});};
 const originalSelector=selector(),gh=[JSON.parse(originalSelector).target];
 const ghBytes=custody.heldBytes(gh[0],134217728),ghSha=files.hash(ghBytes);
 function assertClosed(){
  need(selector()===originalSelector&&custody.heldBytes(ps,131072).equals(heldPs)&&files.hash(custody.heldBytes(gh[0],134217728))===ghSha);
  custody.admitWindowsDirectory(input.sourceRoot,false);
  const text=execFileSync('C:\\Windows\\System32\\WindowsPowerShell\\v1.0\\powershell.exe',['-NoLogo','-NoProfile','-NonInteractive','-File',ps],{input:json(request),encoding:'utf8',timeout:30000,maxBuffer:4096,windowsHide:true,stdio:['pipe','pipe','pipe'],env:{SystemRoot:'C:\\Windows',WINDIR:'C:\\Windows',PATH:'C:\\Windows\\System32',TEMP:process.env.TEMP,TMP:process.env.TMP}});
  need(same(JSON.parse(text),{kind:'aglit-windows-publication-occurrences-closed-v1',recordedOccurrencesClosed:true}));
 }
 return{assertClosed,gh:gh[0]};
}
module.exports={prepare,assertCustodyParent};
