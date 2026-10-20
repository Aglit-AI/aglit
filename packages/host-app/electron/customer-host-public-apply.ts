import fs from 'node:fs';
import path from 'node:path';
import { createHash, randomUUID } from 'node:crypto';
import { spawn } from 'node:child_process';
import { customerInstaller, parseReceipt, publicReleaseUrl, type ReleaseReceipt } from '../../../scripts/deploy/github-package-contract.cjs';

const fail = () => Error('Original native Host update remains unresolved');
const hash = (bytes: Buffer) => createHash('sha256').update(bytes).digest('hex');
const canonical = (value: string) => process.platform === 'win32' ? value.toLowerCase() : value;
const shell = (value: string) => "'" + value.replace(/'/g, "'\\''") + "'";
const powershell = (value: string) => "'" + value.replace(/'/g, "''") + "'";
const stamp = (s: fs.Stats) => [s.dev,s.ino,s.nlink,s.mode,s.uid,s.size,s.mtimeMs,s.ctimeMs].join(':');

function read(file: string, maximum = 65536): Buffer {
  const before=fs.lstatSync(file);
  if (!before.isFile() || before.isSymbolicLink() || before.nlink!==1 || before.size<1 || before.size>maximum ||
      canonical(fs.realpathSync(file))!==canonical(path.resolve(file))) throw fail();
  const fd=fs.openSync(file,fs.constants.O_RDONLY|(fs.constants.O_NOFOLLOW||0));
  try {
    if(stamp(fs.fstatSync(fd))!==stamp(before))throw fail();
    const bytes=fs.readFileSync(fd);
    if(bytes.length!==before.size||stamp(fs.fstatSync(fd))!==stamp(before)||stamp(fs.lstatSync(file))!==stamp(before))throw fail();
    return bytes;
  } finally {fs.closeSync(fd);}
}

/** Same-user native worker. The existing installer owns signatures, original
 * installation/process admission, private prepare-update and VM preservation.
 * This launcher never kills an app/VM or supplies a private native capability. */
export async function applyPublicHostRelease(deps: {
  profile:string; resourcesPath:string; installedVersion:string;
  mode:'adopted'|'current-customer'|'factory-customer'; assertOwner():Promise<void>;
}, update: { receipt:ReleaseReceipt; file:string; repository:string }):Promise<'applying'> {
  await deps.assertOwner();
  const receipt=parseReceipt(update.receipt), repository=publicReleaseUrl('host-app',update.repository);
  if(receipt.package!=='host-app'||receipt.platform!==(process.platform==='darwin'?'mac':process.platform==='win32'?'win':'')||
     !['adopted','current-customer','factory-customer'].includes(deps.mode)||deps.mode==='current-customer'&&process.platform!=='win32'||deps.mode==='factory-customer'&&process.platform!=='darwin'||
     !/^\d+\.\d+\.\d+$/.test(deps.installedVersion)||receipt.version.split('.').some(value=>Number(value)>65535))throw fail();
  const next=receipt.version.split('.').map(Number),current=deps.installedVersion.split('.').map(Number);
  const difference=next.map((value,index)=>value-current[index]).find(value=>value!==0)??0;
  if(difference<=0)throw fail();
  const entry=JSON.parse(read(path.join(deps.resourcesPath,'customer-host-entry.json'),16384).toString('utf8'));
  if(entry.kind!=='aglit-customer-controller-entry-v1'||!/^[a-f0-9]{40}$/.test(entry.sourceCommit)||entry.version!==deps.installedVersion)throw fail();
  const executable=fs.realpathSync(process.execPath);
  const target=process.platform==='darwin'?path.resolve(executable,'../../..'):path.dirname(executable);
  if(process.platform==='darwin'){
    if(![path.join(process.env.HOME||'','Applications','Aglit AI.app'),'/Applications/Aglit AI.app'].includes(target)||
       canonical(path.join(target,'Contents','Resources'))!==canonical(fs.realpathSync(deps.resourcesPath)))throw fail();
  }else{
    const local=process.env.LOCALAPPDATA;
    if(!local||canonical(target)!==canonical(path.join(local,'Programs','Aglit AI'))||
       canonical(executable)!==canonical(path.join(target,'Aglit AI.exe'))||canonical(path.join(target,'resources'))!==canonical(fs.realpathSync(deps.resourcesPath)))throw fail();
  }
  const asset=receipt.assets[0], directory=path.dirname(update.file);
  const expectedRoot=path.join(deps.profile,repository.endsWith('-canary')?'public-host-updates-canary':'public-host-updates');
  if(canonical(directory)!==canonical(path.join(expectedRoot,'v'+receipt.version))||path.basename(update.file)!==asset.name||
     canonical(fs.realpathSync(directory))!==canonical(directory))throw fail();
  const cached=parseReceipt(JSON.parse(read(path.join(directory,'github-release-'+receipt.platform+'.json')).toString('utf8')));
  if(JSON.stringify(cached)!==JSON.stringify(receipt))throw fail();
  const before=fs.lstatSync(update.file), sha256=createHash('sha256'),sha512=createHash('sha512');
  if(!before.isFile()||before.isSymbolicLink()||before.nlink!==1||before.size!==asset.size)throw fail();
  for await(const bytes of fs.createReadStream(update.file)){sha256.update(bytes);sha512.update(bytes);}
  if(stamp(before)!==stamp(fs.lstatSync(update.file))||sha256.digest('hex')!==asset.sha256||sha512.digest('base64')!==asset.sha512)throw fail();
  // One unresolved native handoff blocks replacement requests, including a newer
  // candidate. A genuinely running new entry may archive its old launch intent.
  const intent=path.join(deps.profile,'public-host-update-application.json');
  if(fs.existsSync(intent)){
    const old=JSON.parse(read(intent,16384).toString('utf8'));
    if(old.kind!=='aglit-public-host-update-intent-v1'||old.sourceCommit!==entry.sourceCommit||old.version!==entry.version||
       typeof old.result!=='string'||!path.isAbsolute(old.result)||!path.basename(path.dirname(old.result)).startsWith('.native-apply-')||
       canonical(path.dirname(path.dirname(old.result)))!==canonical(path.join(expectedRoot,'v'+entry.version)))throw fail();
    const outcome=JSON.parse(read(old.result,1024).toString('utf8'));
    if(Object.keys(outcome).join(',')!=='installerExitCode'||outcome.installerExitCode!==0)throw fail();
    fs.renameSync(intent,path.join(deps.profile,'public-host-update-adopted-'+randomUUID()+'.json'));
  }
  const scripts=process.platform==='darwin'?['install-shared-host-controller.sh']:['install-shared-host-controller.ps1','current-customer-host-preservation.ps1'];
  const scriptBytes=scripts.map(name=>({name,bytes:read(path.join(deps.resourcesPath,'host-update',name),262144)}));
  const work=fs.mkdtempSync(path.join(directory,'.native-apply-'));fs.chmodSync(work,0o700);
  for(const script of scriptBytes)fs.writeFileSync(path.join(work,script.name),script.bytes,{flag:'wx',mode:0o600});
  const manifest=path.join(work,'installer.json');
  fs.writeFileSync(manifest,JSON.stringify(customerInstaller(receipt))+'\n',{flag:'wx',mode:0o600});
  const result=path.join(work,'result.json'), log=path.join(work,'native.log');
  let worker:string,program:string,args:string[];
  if(process.platform==='darwin'){
    worker=path.join(work,'apply.sh');program='/bin/sh';args=[worker];
    const command=['/bin/sh',path.join(work,scripts[0]),'--installer',update.file,'--manifest',manifest,'--source',receipt.sourceCommit,'--sha256',asset.sha256,'--target',target,...(deps.mode==='factory-customer'?['--current-factory']:[])].map(shell).join(' ');
    fs.writeFileSync(worker,'#!/bin/sh\nset +x\numask 077\n'+command+' >'+shell(log)+' 2>&1\nstatus=$?\nprintf \'{"installerExitCode":%s}\\n\' "$status" >'+shell(result)+'\n[ "$status" = 0 ] || exit "$status"\nexec /usr/bin/open --env '+shell('AGLIT_PUBLIC_RELEASE_URL='+repository)+' '+shell(target)+'\n',{flag:'wx',mode:0o600});
  }else{
    const system=process.env.SystemRoot;if(!system||!path.win32.isAbsolute(system))throw fail();
    program=path.win32.join(system,'System32','WindowsPowerShell','v1.0','powershell.exe');
    worker=path.join(work,'apply.ps1');args=['-NoLogo','-NoProfile','-NonInteractive','-File',worker];
    const policy=receipt.windowsSigningPolicy==='unsigned-user-accepted'?' -AllowUnsignedWindows':' -ExpectedPublisherSubject '+powershell(receipt.publisher!.subject)+' -ExpectedPublisherCertificateThumbprint '+powershell(receipt.publisher!.certificateThumbprint);
    const command='& '+powershell(path.join(work,scripts[0]))+' -Installer '+powershell(update.file)+' -Manifest '+powershell(manifest)+' -Source '+powershell(receipt.sourceCommit)+' -Sha256 '+powershell(asset.sha256)+policy+(deps.mode==='current-customer'?' -CurrentCustomer':'');
    // A separate native child owns installer exit; its trap cannot terminate the
    // worker before the real exit code is retained. No secret is put in argv.
    const invocation='& '+powershell(program)+' -NoLogo -NoProfile -NonInteractive -Command '+powershell(command)+' *> '+powershell(log);
    fs.writeFileSync(worker,"$ErrorActionPreference='Stop'\n"+invocation+"\n$code=$LASTEXITCODE\n[IO.File]::WriteAllText("+powershell(result)+",('{\"installerExitCode\":'+$code+'}'),(New-Object Text.UTF8Encoding($false)))\nexit $code\n",{flag:'wx',mode:0o600});
  }
  await deps.assertOwner();
  const payload={kind:'aglit-public-host-update-intent-v1',sourceCommit:receipt.sourceCommit,version:receipt.version,previousSource:entry.sourceCommit,repository,installerSha256:asset.sha256,receiptSha256:hash(Buffer.from(JSON.stringify(receipt))),worker,result,startedAt:Date.now()};
  fs.writeFileSync(intent,JSON.stringify(payload)+'\n',{flag:'wx',mode:0o600});
  const env:NodeJS.ProcessEnv={PATH:process.platform==='darwin'?'/usr/bin:/bin:/usr/sbin:/sbin':path.win32.join(process.env.SystemRoot!,'System32'),AGLIT_PUBLIC_RELEASE_URL:repository};
  for(const name of process.platform==='darwin'?['HOME','USER','LOGNAME','TMPDIR']:['SystemRoot','USERPROFILE','APPDATA','LOCALAPPDATA','TEMP','TMP'])if(process.env[name]!==undefined)env[name]=process.env[name];
  await new Promise<void>((resolve,reject)=>{
    const child=spawn(program,args,{detached:true,stdio:'ignore',windowsHide:true,env});
    child.once('error',()=>reject(fail()));child.once('spawn',()=>{
      try{
        const pid=child.pid;if(typeof pid!=='number'||!Number.isSafeInteger(pid)||pid<=1)throw fail();
        fs.writeFileSync(path.join(work,'worker.json'),JSON.stringify({pid,program,scriptSha256:hash(read(worker)),startedAt:Date.now()})+'\n',{flag:'wx',mode:0o600});
        child.unref();resolve();
      }catch{child.unref();reject(fail());}
    });
  });
  return 'applying';
}
