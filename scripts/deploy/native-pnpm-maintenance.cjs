'use strict';
// Run before acquiring the outer store lock: an interrupted idle visit can
// retain that lock as well as the original native CAS/metadata namespace locks.
const fs=require('node:fs'),path=require('node:path'),os=require('node:os');
const {spawnSync,execFileSync}=require('node:child_process');
const root=path.resolve(__dirname,'../..'),need=(v,m)=>{if(!v)throw Error(m);};
function privateBytes(file){
 const s=fs.lstatSync(file,{bigint:true});
 need(s.isFile()&&!s.isSymbolicLink()&&s.nlink===1n&&s.uid===BigInt(process.getuid())&&!(s.mode&0o077n)&&s.size<=65536n&&fs.realpathSync(file)===file,'Original private native owner required');
 const fd=fs.openSync(file,fs.constants.O_RDONLY|fs.constants.O_NOFOLLOW),stamp=s=>['dev','ino','mode','uid','gid','nlink','size','birthtimeNs','mtimeNs','ctimeNs'].map(k=>String(s[k])).join(':');
 try{const bytes=fs.readFileSync(fd);need(BigInt(bytes.length)===s.size&&stamp(s)===stamp(fs.fstatSync(fd,{bigint:true}))&&stamp(s)===stamp(fs.lstatSync(file,{bigint:true})),'Original native owner changed');return bytes;}finally{fs.closeSync(fd);}
}
function recoverRetained(){
 const ownerFile=path.join(os.userInfo().homedir,'.aglit-ai/native-pnpm-store/.metadata-lock/owner.json');
 if(!fs.existsSync(ownerFile))return {state:'empty'};
 const owner=JSON.parse(privateBytes(ownerFile));
 need(Object.keys(owner).sort().join(',')==='id,kind,operation,parent,pid,requestSha256,source,version'&&owner.kind==='aglit-native-pnpm-store-owner-v1'&&owner.version===1&&/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/.test(owner.id)&&Number.isSafeInteger(owner.pid)&&owner.pid>1,'Original retained native owner required');
 // PID absence is only a hint to inspect positive original command closure.
 try{process.kill(owner.pid,0);return {state:'protected'};}catch(error){if(error.code!=='ESRCH')throw error;}
 const result=spawnSync('/usr/bin/python3',[path.join(__dirname,'recover-native-pnpm-owner.py'),owner.id,'--apply'],{cwd:root,env:{...process.env,PYTHONDONTWRITEBYTECODE:'1'},encoding:'utf8',timeout:150000,maxBuffer:65536,shell:false});
 need(!result.error&&!result.signal&&result.status===0&&!result.stderr,'Retained native owner remains unconfirmed');
 const value=JSON.parse(result.stdout);
 need(value.kind==='aglit-native-pnpm-namespace-recovery-complete-v1'&&value.version===1&&value.id===owner.id&&value.namespaceLeasesReleased===true&&value.originalInstallAccepted===false&&value.sourceRetirementAuthorized===false,'Positive original namespace recovery required');
 console.log(JSON.stringify({nativePnpmNamespaceRecovery:value}));
 return {state:'completed'};
}
module.exports={recoverRetained};
let diagnosticPhase='entry';
if(require.main===module)try{
 const args=process.argv.slice(2),config=path.join(os.userInfo().homedir,'.aglit-ai/package-cd/config.json');
 need(process.platform==='darwin'&&args.length===2&&args[0]==='--prune'&&args[1]===config,'Canonical idle maintenance only');
 diagnosticPhase='frozen-helper-source';
 const source=execFileSync('/usr/bin/git',['rev-parse','HEAD'],{cwd:root,encoding:'utf8',timeout:5000}).trim();
 for(const name of ['scripts/deploy/native-pnpm-maintenance.cjs','scripts/deploy/recover-native-pnpm-owner.py']){
  const committed=execFileSync('/usr/bin/git',['--no-optional-locks','show',source+':'+name],{cwd:root,timeout:10000,maxBuffer:1024*1024,env:{...process.env,GIT_NO_LAZY_FETCH:'1',GIT_OPTIONAL_LOCKS:'0'}});
  need(fs.readFileSync(path.join(root,name)).equals(committed),'Frozen native recovery helper required');
 }
 diagnosticPhase='namespace-recovery';
 recoverRetained();
 diagnosticPhase='native-child';
 const result=spawnSync(process.execPath,[path.join(__dirname,'native-pnpm-store.cjs'),...args],{cwd:root,env:process.env,stdio:'inherit',shell:false});
 need(!result.error&&!result.signal&&Number.isInteger(result.status),'Original idle prune closure required');process.exitCode=result.status;
}catch(error){
 const codes={'Frozen native recovery helper required':'frozen-source-changed','Original retained native owner required':'retained-owner-unqualified','Retained native owner remains unconfirmed':'retained-owner-unconfirmed','Positive original namespace recovery required':'namespace-recovery-unconfirmed','Original idle prune closure required':'native-child-closure-unavailable'};
 console.error(JSON.stringify({kind:'aglit-native-pnpm-refusal-v1',phase:diagnosticPhase,code:codes[error?.message]??'observation-unavailable'}));
 console.error('Native pnpm maintenance deferred; original store/owners preserved.');process.exitCode=75;
}
