import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import {randomUUID} from 'node:crypto';
import {execFileSync} from 'node:child_process';
import {app} from 'electron';
import {hostDevelopmentRoot} from './profile';

/** Explicit local maintenance only. No branches, primary checkouts, ignored
 * content, running sources, configured services or locked checkouts are removed. */
export function purgeMergedWindowsWorktrees(assertOwner:()=>void,progress:(phase:string)=>void=()=>{}){
 progress("owner");assertOwner();if(app.isPackaged||process.platform!=='win32'||process.env.NODE_ENV!=='development')throw Error('Native development maintenance required');
 progress("source");const source=fs.realpathSync(path.resolve(__dirname,'../../..'));
 const gitExecutable=path.join(process.env.ProgramFiles!,'Git','cmd','git.exe');
 const git=(cwd:string,args:string[],timeout=20000)=>execFileSync(gitExecutable,['--no-optional-locks','-c','core.fsmonitor=false','-C',cwd,...args],{encoding:'utf8',windowsHide:true,timeout,maxBuffer:8*1024**2,env:{...process.env,PATH:[path.join(os.homedir(),'AppData','Local','Microsoft','WinGet','Packages','GitHub.cli_Microsoft.Winget.Source_8wekyb3d8bbwe','bin'),path.dirname(gitExecutable),path.join(path.dirname(path.dirname(gitExecutable)),'usr','bin'),path.join(process.env.SystemRoot!,'System32'),process.env.SystemRoot!].join(';'),GH_CONFIG_DIR:path.join(os.homedir(),'AppData','Roaming','GitHub CLI'),GIT_OPTIONAL_LOCKS:'0',GIT_NO_LAZY_FETCH:'1',GIT_TERMINAL_PROMPT:'0'}});
 progress("git-root");const common=path.resolve(source,git(source,['rev-parse','--git-common-dir']).trim());
 if(path.basename(common)!=='.git')throw Error('Original primary repository required');
 progress("ledger");const repo=path.dirname(common),root=path.join(hostDevelopmentRoot(),'worktree-maintenance');fs.mkdirSync(root,{recursive:true});
 const leaseDir=path.join(os.homedir(),'.aglit-ai','deploy','aglit-ai','.deploy-locks');fs.mkdirSync(leaseDir,{recursive:true});
 const lease=path.join(leaseDir,'desktop-app-deploy-win32.lock'),guard=lease+'.acquire',token=randomUUID();
 progress("deploy-lock");fs.mkdirSync(guard);let leased=false;
 try{
  if(fs.existsSync(lease))throw Error('Existing deploy owner preserved');
  fs.writeFileSync(lease,JSON.stringify({pid:process.pid,token,platform:'win32',hostname:os.hostname(),cwd:process.cwd(),sourceRoot:source,command:'manual-merged-worktree-maintenance',startedAt:new Date().toISOString(),heartbeatAt:new Date().toISOString()}),{flag:'wx'});leased=true;
 }finally{fs.rmdirSync(guard);}
 const rows:{path:string;head?:string;state:string;reason?:string;freeBefore?:number;freeAfter?:number}[]=[];
 const ledger=path.join(root,'purge-'+Date.now()+'.json');
 const free=()=>{const stat=fs.statfsSync(repo);return stat.bavail*stat.bsize;};
 const record={kind:'aglit-windows-merged-worktree-purge-v1',freeBefore:free(),freeAfter:0,rows};
 const persist=()=>fs.writeFileSync(ledger,JSON.stringify(record),{mode:0o600});
 const registrations=()=>git(repo,['worktree','list','--porcelain','-z']).split('\0\0').filter(Boolean).map(block=>Object.fromEntries(block.split('\0').filter(Boolean).map(field=>{const i=field.indexOf(' ');return i<0?[field,'']:[field.slice(0,i),field.slice(i+1)];})));
 const adapter=path.join(source,'packages','desktop-app','scripts','inspect-dev-generation-windows.ps1');
 const native=(action:string,candidate?:string)=>{const out=execFileSync(path.join(process.env.SystemRoot!,'System32','WindowsPowerShell','v1.0','powershell.exe'),['-NoProfile','-NonInteractive','-WindowStyle','Hidden','-ExecutionPolicy','Bypass','-File',adapter,'-Action',action,...(candidate?['-Candidate',candidate]:[])],{windowsHide:true,encoding:'utf8',timeout:60000,maxBuffer:64*1024**2});const value=JSON.parse(out.replace(/^\uFEFF/,''));if(value.complete!==true||!Array.isArray(value.references))throw Error('Complete native reference inventory required');return value.references as string[];};
 const norm=(value:string)=>value.replace(/\\/g,'/').toLowerCase();
 const overlaps=(left:string,right:string)=>{const a=norm(left),b=norm(right);return a===b||a.startsWith(b+'/')||b.startsWith(a+'/');};
 const pins=()=>{const found:string[]=[];for(const file of [path.join(os.homedir(),'.aglit-ai','pipeline','config.json'),path.join(os.homedir(),'.aglit-ai','package-cd','config.json')]){if(!fs.existsSync(file))continue;const st=fs.lstatSync(file);if(!st.isFile()||st.isSymbolicLink()||st.nlink!==1||st.size>1024**2||fs.realpathSync(file)!==file)throw Error('Original service configuration required');const add=(value:unknown,key='')=>{if(typeof value==='string'&&path.isAbsolute(value)){if(key==='releasePipelineDirectory'){
       // The configured pool contains independent task worktrees as well as
       // release lanes. Preserve every canonical source/cache/store lane; the
       // pool directory itself is never a removal candidate.
       for(const lane of ['h','u','shared','desktop','host-app','public-api','mobile','web'])found.push(path.join(value,lane));
       for(const item of registrations()){const rel=path.relative(value,item.worktree);if(rel&&!rel.startsWith('..')&&!path.isAbsolute(rel)&&/(?:^|[\\/])(?:source|s|sources|cache|c)(?:[\\/]|$)/.test(rel))found.push(item.worktree);}
      }else found.push(value);
     }else if(Array.isArray(value))value.forEach(item=>add(item,key));else if(value&&typeof value==='object')Object.entries(value).forEach(([name,item])=>add(item,name));};add(JSON.parse(fs.readFileSync(file,'utf8')));}return found;};
 const inspect=(entry:Record<string,string>,refs:string[])=>{
  const candidate=entry.worktree;
  if(!candidate||entry.locked!==undefined||overlaps(candidate,repo)||overlaps(candidate,source))return 'primary-active-or-locked';
  const canonical=fs.realpathSync(candidate);if(norm(canonical)!==norm(candidate)||fs.lstatSync(candidate).isSymbolicLink())return 'noncanonical';
  if(pins().some(pin=>overlaps(candidate,pin)))return 'configured-service';
  if(refs.some(ref=>norm(ref).includes(norm(candidate))))return 'native-reference';
  try{git(candidate,['merge-base','--is-ancestor',entry.HEAD,'origin/master']);}catch{return 'unmerged-or-unknown';}
  if(git(candidate,['status','--porcelain=v1','--untracked-files=all']).trim())return 'dirty';
  if(git(candidate,['ls-files','--others','--ignored','--exclude-standard','--directory','-z']))return 'protected-ignored-content';
  return null;
 };
 try{
  progress('fetch');git(repo,['fetch','--quiet','origin','refs/heads/master:refs/remotes/origin/master'],120000);
  const entries=registrations(),deadline=Date.now()+180000;let removed=0;
  progress('native-inventory');let refs=native('worktree-inventory');
  for(const entry of entries){const row={path:entry.worktree,head:entry.HEAD,state:'preserved',reason:''};rows.push(row);
   try{
    if(removed>=16||Date.now()>deadline){row.reason='bounded-batch';continue;}
    const reason=inspect(entry,refs);if(reason){row.reason=reason;continue;}
    native('worktree',entry.worktree);assertOwner();
    const fresh=registrations().find(r=>r.worktree===entry.worktree);
    if(JSON.stringify(fresh)!==JSON.stringify(entry)){row.reason='registration-changed';continue;}
    refs=native('worktree-inventory');const recheck=inspect(entry,refs);if(recheck){row.reason=recheck;continue;}
    native('worktree',entry.worktree);
    row.state='removal-intent';persist();
    progress('git-remove');let removalStatus:number|undefined;try{git(repo,['worktree','remove','--',entry.worktree],600000);}catch(error){removalStatus=(error as {status?:number}).status;}progress('removal-readback');
    if(!entry.branch||git(repo,['rev-parse','--verify',entry.branch]).trim()!==entry.HEAD)throw Error('Original recovery branch changed');
    (row as typeof row&{gitRemovalStatus?:number}).gitRemovalStatus=removalStatus??0;
    const stillOnDisk=fs.existsSync(entry.worktree),stillRegistered=registrations().some(r=>r.worktree===entry.worktree);(row as typeof row&{readback?:object}).readback={stillOnDisk,stillRegistered};if(stillOnDisk||stillRegistered)throw Error('Removal readback unconfirmed');
    row.state='removed';row.reason='merged-clean-inactive';removed++;
   }catch(error){const failure=error as {code?:string;message?:string;status?:number};(row as typeof row&{diagnostic?:object}).diagnostic={nativeCode:failure.code??null,status:failure.status??null,readback:failure.message==='Removal readback unconfirmed'};row.reason=['ENOENT','EACCES','EPERM'].includes(failure.code??'')?'native-'+failure.code:'guard-or-removal-deferred';if(row.state!=='removal-intent')row.state='preserved';}
   finally{record.freeAfter=free();persist();}
  }
  record.freeAfter=free();persist();return record;
 }finally{
  if(leased){const owner=JSON.parse(fs.readFileSync(lease,'utf8'));if(owner.pid===process.pid&&owner.token===token)fs.unlinkSync(lease);}
 }
}
