import type { ComputerSetupResources } from '../../host-setup-shared/src/contracts/customer-computer-resources';
import {runCustomerWindowsVerification,ensureCustomerWindowsPrivateDirectory} from '../../desktop-app/electron/customer-windows-private-custody';
import { customerVmResourceLimits, parseCustomerVmResources, type CustomerVmResourceState } from '../../host-setup-shared/src/contracts/customer-vm-resources';
import {customerWindowsDefaultGuestCredential,type CustomerWindowsGuestUser} from './customer-windows-guest-credential-policy';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { createHash, randomUUID } from 'node:crypto';
import { execFile, spawn } from 'node:child_process';
import { customerWindowsExecutionEngine, customerWindowsPowerShell, customerWindowsPowerShellEnvironment, readCustomerWindowsNativeFacts, type CustomerWindowsNativeFacts } from '../../desktop-app/electron/customer-windows-native';
import { customerMiniComputerRoot } from './customer-mini-computers';

const uuid = /^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/;
export interface CustomerWindowsGuestRecord {
  kind: 'customer-windows-guest-v1'; sid: string; hostBinding: string; installationId: string;
  vmId: string; phase: 'creating' | 'setup'; imageSha256: string;
}
/** Source Host only. Metadata routes a read; native parent/peer proof is still required. */
export interface CustomerWindowsInstallerConsoleContext {
 readonly enginePid:number;readonly parentPid:number;readonly enginePath:string;readonly parentPath:string;
 readonly profile:string;readonly sid:string;readonly port:number;readonly signal:AbortSignal;
 assertCurrent():void;dispose():void;
}
export interface CustomerWindowsGuestDependencies {
  /** Native app.getPath('userData'), never a renderer-selected directory. */
  profile: string;
  assertRuntime(): void;
  /** Must show native consent for this exact local VM; no cloud-account requirement. */
  assertConsent(action: 'create-mini-computer' | 'open-mini-computer' | 'stop-mini-computer', vmId: string): Promise<void>;
  /** Native picker/verified download; expected digest supplied by trusted release metadata. */
  selectWindowsImage(): Promise<{ path: string; sha256: string } | null>;
}

const executableScript = String.raw`
$ErrorActionPreference='Stop'
$exe=Join-Path ([Environment]::GetFolderPath('ProgramFiles')) 'Oracle\VirtualBox\VBoxManage.exe'
$item=Get-Item -LiteralPath $exe -Force
if ($item.Attributes -band [IO.FileAttributes]::ReparsePoint) { throw 'Installed executable required' }
$sig=Get-AuthenticodeSignature -LiteralPath $exe
if ($sig.Status -ne 'Valid' -or !$sig.SignerCertificate -or $sig.SignerCertificate.Subject -notmatch '(^|,\s*)O=(Oracle Corporation|"Oracle America, Inc\.")(,|$)') { throw 'Verified Oracle publisher required' }
[Console]::Write($exe)
`;
const resourceIdentityScript = String.raw`
$ErrorActionPreference='Stop'
$r=[Console]::In.ReadToEnd()|ConvertFrom-Json
$stream=[IO.File]::Open($r.config,[IO.FileMode]::Open,[IO.FileAccess]::Read,[IO.FileShare]::Read)
try{
 if($stream.Length -gt 2097152){throw 'Bounded VM configuration required'}
 $raw=New-Object byte[] ([int]$stream.Length);$offset=0
 while($offset -lt $raw.Length){$count=$stream.Read($raw,$offset,$raw.Length-$offset);if($count -le 0){throw 'Complete VM configuration required'};$offset+=$count}
}finally{$stream.Dispose()}
$memory=[IO.MemoryStream]::new($raw,$false)
$settings=New-Object Xml.XmlReaderSettings
$settings.DtdProcessing=[Xml.DtdProcessing]::Prohibit;$settings.XmlResolver=$null
$reader=[Xml.XmlReader]::Create($memory,$settings)
try{$doc=New-Object Xml.XmlDocument;$doc.XmlResolver=$null;$doc.Load($reader)}finally{$reader.Dispose();$memory.Dispose()}
$fullSha=[Security.Cryptography.SHA256]::Create()
try{$configurationSha256=([BitConverter]::ToString($fullSha.ComputeHash($raw))).Replace('-','').ToLowerInvariant()}finally{$fullSha.Dispose()}
$m=$doc.SelectSingleNode('//*[local-name()="Machine"]')
if(!$m -or $m.uuid.Trim('{}') -ne $r.vmId){throw 'Original VM required'}
foreach($n in $m.SelectNodes('.//*[local-name()="CPU"]')){$n.RemoveAttribute('count')}
foreach($n in $m.SelectNodes('.//*[local-name()="Memory"]')){$n.RemoveAttribute('RAMSize')}
$m.RemoveAttribute('lastStateChange')
$display=$null
foreach($n in @($m.SelectNodes('.//*[local-name()="ExtraDataItem"]'))){
 if($n.GetAttribute('name') -ceq 'VBoxInternal2/EfiGraphicsResolution'){
  if($n.GetAttribute('value') -notmatch '^([0-9]{3,4})x([0-9]{3,4})$'){throw 'Native display value unavailable'}
  $display=@{width=[int]$Matches[1];height=[int]$Matches[2]};[void]$n.ParentNode.RemoveChild($n)
 }
}
foreach($n in @($m.SelectNodes('.//*[local-name()="ExtraData"]'))){if(!$n.HasChildNodes){[void]$n.ParentNode.RemoveChild($n)}}
$sha=[Security.Cryptography.SHA256]::Create()
try{$digest=([BitConverter]::ToString($sha.ComputeHash([Text.Encoding]::UTF8.GetBytes($doc.OuterXml)))).Replace('-','').ToLowerInvariant()}finally{$sha.Dispose()}
$check=[Security.Cryptography.SHA256]::Create()
try{$after=([BitConverter]::ToString($check.ComputeHash([IO.File]::ReadAllBytes($r.config)))).Replace('-','').ToLowerInvariant()}finally{$check.Dispose()}
if($after -cne $configurationSha256){throw 'Original configuration changed during read'}
@{identitySha256=$digest;configurationSha256=$configurationSha256;display=$display}|ConvertTo-Json -Compress
`;
const vmBoundaryScript = String.raw`
$ErrorActionPreference='Stop'
$r=[Console]::In.ReadToEnd() | ConvertFrom-Json
$item=Get-Item -LiteralPath $r.config -Force
if (($item.Attributes -band [IO.FileAttributes]::ReparsePoint) -or $item.Length -gt 2097152) { throw 'Canonical local VM configuration required' }
$settings=New-Object Xml.XmlReaderSettings
$settings.DtdProcessing=[Xml.DtdProcessing]::Prohibit; $settings.XmlResolver=$null
$reader=[Xml.XmlReader]::Create($r.config,$settings)
try { $doc=New-Object Xml.XmlDocument; $doc.XmlResolver=$null; $doc.Load($reader) } finally { $reader.Dispose() }
$m=$doc.SelectSingleNode('//*[local-name()="Machine"]')
if (!$m -or $m.uuid.Trim('{}') -ne $r.vmId -or $m.executionEngine -cnotin @('NativeApi','HwVirt')) { throw 'Native enrolled VM required' }
if ($r.requireInitialAudio -eq $true) {
 $audio=@($m.SelectNodes('./*[local-name()="Hardware"]/*[local-name()="AudioAdapter"]'))
 if ($audio.Count -ne 1 -or $audio[0].GetAttribute('controller') -cne 'HDA') { throw 'New Windows guest requires HDA audio' }
}
if ($m.SelectNodes('.//*[local-name()="SharedFolder" or local-name()="HostDrive" or local-name()="DeviceFilter" or local-name()="Forwarding"]').Count -gt 0) { throw 'Host sharing or forwarding not allowed' }
foreach ($node in $m.SelectNodes('.//*[local-name()="Clipboard" or local-name()="DragAndDrop"]')) {
 if ($node.mode -and $node.mode -ne 'Disabled') { throw 'Host clipboard sharing not allowed' }
}
foreach ($node in $m.SelectNodes('.//*[local-name()="RemoteDisplay"]')) {
 if ($node.enabled -eq 'true') { throw 'Remote display not allowed' }
}
$adapters=@($m.SelectNodes('.//*[local-name()="Network"]/*[local-name()="Adapter"]') | Where-Object {$_.enabled -eq 'true'})
if ($adapters.Count -ne 1 -or $adapters[0].slot -ne '0' -or !$adapters[0].SelectSingleNode('./*[local-name()="NAT"]')) { throw 'Private NAT required' }
$media=@($m.SelectNodes('.//*[local-name()="MediaRegistry"]//*[local-name()="HardDisk" or local-name()="Image"]'))
if ($media.Count -lt 2 -or $media.Count -gt 6) { throw 'Exact local guest media required' }
$seen=@{}
foreach ($node in $media) {
 $resolved=[IO.Path]::GetFullPath([IO.Path]::Combine([IO.Path]::GetDirectoryName($r.config),[string]$node.location))
 if ($resolved -ieq $r.disk -and $node.format -eq 'VDI') { $seen.disk=$true }
 elseif ($resolved -ieq $r.image) { $seen.image=$true }
 elseif (@($r.auxiliary) -icontains $resolved) { }
 else { throw 'Foreign guest media preserved' }
}
if (!$seen.disk -or !$seen.image) { throw 'Local media binding changed' }
[Console]::Write('bound')
`;
export {runCustomerWindowsVerification,ensureCustomerWindowsPrivateDirectory} from '../../desktop-app/electron/customer-windows-private-custody';
/** Independent local custody. Does not import global VBox VMs or modify Hyper-V. */
export class CustomerWindowsGuestCustody {
  private readonly root: string;
  private readonly engine: string;
  private busy = false;
  private adopted?: CustomerWindowsNativeFacts;
  constructor(private readonly deps: CustomerWindowsGuestDependencies) {
    if (!path.win32.isAbsolute(deps.profile)) throw new Error('Native Windows profile required');
    this.root = path.win32.join(deps.profile, 'customer-windows-guests-v1');
    // VirtualBox's Windows COM server is shared by this native user. All mini
    // computers in one collection must use its same registry, regardless of
    // which Host window starts first. VM custody and disks remain per profile.
    this.engine = path.win32.join(customerMiniComputerRoot(deps.profile), 'customer-windows-guests-v1', 'engine');
  }
  private async native(): Promise<CustomerWindowsNativeFacts> {
    this.deps.assertRuntime();
    if (process.platform !== 'win32' || process.arch !== 'x64') throw new Error('Windows x64 required');
    const facts = await readCustomerWindowsNativeFacts();
    if (!facts.client || facts.build < 22000) throw new Error('Windows 11 required');
    if (this.adopted && (facts.sid !== this.adopted.sid || facts.hostBinding !== this.adopted.hostBinding))
      throw new Error('Original Windows user and physical computer required');
    this.adopted = facts;
    return facts;
  }
  private async directory(directory: string): Promise<void> { await ensureCustomerWindowsPrivateDirectory(directory); }
  private async privateProfile(): Promise<CustomerWindowsNativeFacts> {
    const facts = await this.native();
    const profile = await fs.promises.realpath(this.deps.profile);
    if (profile.toLowerCase() !== this.deps.profile.toLowerCase()) throw new Error('Canonical native profile required');
    await this.directory(this.root);
    await this.directory(path.win32.dirname(this.engine));
    await this.directory(this.engine);
    await this.directory(path.win32.join(this.root, 'machines'));
    return facts;
  }
  private async ready(): Promise<CustomerWindowsNativeFacts> {
    const facts = await this.privateProfile();
    customerWindowsExecutionEngine(facts);
    return facts;
  }
  private async run(args: string[], timeout: number | null = 30000, input?:Buffer, signal?:AbortSignal): Promise<string> {
    const facts = await this.ready();
    const executable = await runCustomerWindowsVerification(executableScript);
    if (executable.toLowerCase() !== path.win32.join(facts.programFiles, 'Oracle','VirtualBox','VBoxManage.exe').toLowerCase())
      throw new Error('System-installed VirtualBox required');
    const env: NodeJS.ProcessEnv = {};
    for (const name of ['SystemRoot','WINDIR','COMSPEC','TEMP','TMP','LOCALAPPDATA','USERPROFILE','HOMEDRIVE','HOMEPATH'])
      if (process.env[name]) env[name] = process.env[name];
    env.PATH = path.win32.dirname(executable) + ';' + path.win32.join(process.env.SystemRoot!, 'System32');
    env.VBOX_USER_HOME = this.engine;
    signal?.throwIfAborted();
    return new Promise((resolve, reject) => {
      let failed=false,output='';
      const child=execFile(executable, args, { timeout: timeout ?? undefined, maxBuffer: 65536, windowsHide: true, env, signal }, (error, stdout) => {
        failed ||= Boolean(error);output=String(stdout).trim();
      });
      child.once('error',()=>{failed=true;});
      // AbortError may precede process exit; join close before another native operation starts.
      child.once('close',code=>{if(failed||code!==0||signal?.aborted)reject(new Error('Mini computer operation failed; existing machines preserved'));else resolve(output);});
      child.stdin?.on('error',()=>{});child.stdin?.end(input);
    });
  }
  private async record(): Promise<CustomerWindowsGuestRecord | null> {
    const facts = await this.privateProfile();
    const file = path.win32.join(this.root, 'current.json');
    let st: fs.Stats;
    try { st = await fs.promises.lstat(file); }
    catch (error) { if ((error as NodeJS.ErrnoException).code === 'ENOENT') return null; throw error; }
    if (!st.isFile() || st.isSymbolicLink() || st.nlink !== 1 || st.size > 4096) throw new Error('Private local VM record required');
    const v = JSON.parse(await fs.promises.readFile(file, 'utf8')) as CustomerWindowsGuestRecord;
    if (!v || Object.keys(v).sort().join(',') !== 'hostBinding,imageSha256,installationId,kind,phase,sid,vmId' ||
        v.kind !== 'customer-windows-guest-v1' || v.sid !== facts.sid || v.hostBinding !== facts.hostBinding ||
        !uuid.test(v.installationId) || !uuid.test(v.vmId) || !['creating','setup'].includes(v.phase) || !/^[a-f0-9]{64}$/.test(v.imageSha256))
      throw new Error('Original native Windows VM custody required');
    return v;
  }
  private async write(v: CustomerWindowsGuestRecord): Promise<void> {
    await this.ready();
    const temp = path.win32.join(this.root, randomUUID() + '.tmp');
    await fs.promises.writeFile(temp, JSON.stringify(v), { flag: 'wx' });
    await fs.promises.rename(temp, path.win32.join(this.root, 'current.json'));
  }
  async prepareUnattended(passwordFile:string,user:CustomerWindowsGuestUser,signal?:AbortSignal,retry=false):Promise<void>{
    const record=await this.ownerRecord();const state=await this.verifyVm(record);
    if(state!=='poweroff')throw new Error('Stopped new mini computer required');
    const folder=path.win32.join(this.root,'machines','aglit-'+record.vmId);
    const disk=await fs.promises.lstat(path.win32.join(folder,'system.vdi'));
    if(disk.size>32*1024**2)throw new Error('Existing guest installation preserved');
    if(path.win32.dirname(passwordFile).toLowerCase()!==this.root.toLowerCase()||!/^guest-password-[a-f0-9-]{36}\.tmp$/.test(path.win32.basename(passwordFile)))throw new Error('Private generated guest password required');
    const p=await fs.promises.lstat(passwordFile);
    if(!p.isFile()||p.isSymbolicLink()||p.nlink!==1||p.size<6||p.size>256||(await fs.promises.realpath(passwordFile)).toLowerCase()!==passwordFile.toLowerCase())throw new Error('Canonical guest password file required');
    if(user!=='aglit'&&user!=='admin')throw new Error('Owned customer guest user required');
    if(p.size<16){const bytes=await fs.promises.readFile(passwordFile);try{if(user!==customerWindowsDefaultGuestCredential.user||!bytes.equals(Buffer.from(customerWindowsDefaultGuestCredential.password+'\n')))throw new Error('Explicit fresh customer guest default required');}finally{bytes.fill(0);}}
    const facts=await this.ready();const original=path.win32.join(facts.programFiles,'Oracle','VirtualBox','VBoxGuestAdditions.iso');
    const hash=createHash('sha256');for await(const chunk of fs.createReadStream(original))hash.update(chunk);
    if(hash.digest('hex')!=='4c6ba898e37b307cf9088be8ff480d9aec13bb0e395aaf31c78d564bb35916e7')throw new Error('Verified VirtualBox guest additions required');
    const additions=path.win32.join(folder,'guest-additions.iso');
    if (!retry) await fs.promises.copyFile(original,additions,fs.constants.COPYFILE_EXCL);
    else {
      const st=await fs.promises.lstat(additions);
      if(!st.isFile()||st.isSymbolicLink()||st.nlink!==1||(await fs.promises.realpath(additions)).toLowerCase()!==additions.toLowerCase())throw Error('Original guest additions preserved');
      const existing=createHash('sha256');for await(const chunk of fs.createReadStream(additions,{highWaterMark:4*1024**2}))existing.update(chunk);
      if(existing.digest('hex')!=='4c6ba898e37b307cf9088be8ff480d9aec13bb0e395aaf31c78d564bb35916e7')throw Error('Original guest additions preserved');
    }
    const prior: {file:string;bytes:Buffer;stamp:string}[]=[];
    const stamp=(st:fs.Stats)=>[st.dev,st.ino,st.size,st.mtimeMs,st.ctimeMs].join(':');
    const attempt=retry?randomUUID():undefined;
    if(retry){
      const historyRoot=path.win32.join(this.root,'preparation-history-v1');await this.directory(historyRoot);
      const history=path.win32.join(historyRoot,attempt!);await ensureCustomerWindowsPrivateDirectory(history,true);
      for(const name of ['native-auxiliary-media.json','native-staging-files.json']){
        const file=path.win32.join(folder,name);const st=await fs.promises.lstat(file).catch(error=>{if(error.code==='ENOENT')return null;throw error;});
        if(!st)continue;
        if(!st.isFile()||st.isSymbolicLink()||st.nlink!==1||st.size>4096||(await fs.promises.realpath(file)).toLowerCase()!==file.toLowerCase())throw Error('Original preparation metadata preserved');
        const bytes=await fs.promises.readFile(file);
        if(stamp(st)!==stamp(await fs.promises.lstat(file)))throw Error('Original preparation metadata changed');
        await fs.promises.writeFile(path.win32.join(history,name),bytes,{flag:'wx'});prior.push({file,bytes,stamp:stamp(st)});
      }
      // A retry changes only installation media, never the original VM or disk.
      await fs.promises.copyFile(path.win32.join(folder,'aglit-'+record.vmId+'.vbox'),path.win32.join(history,'before.vbox'),fs.constants.COPYFILE_EXCL);
    }
    const template=path.win32.join(process.resourcesPath,'customer-windows-unattended.xml');
    const templateStat=await fs.promises.lstat(template);
    if(!templateStat.isFile()||templateStat.isSymbolicLink()||templateStat.size>16384)throw new Error('Reviewed Windows answer template required');
    const templateBytes=await fs.promises.readFile(template);
    if(createHash('sha256').update(templateBytes).digest('hex')!=='bdef4f93602f321f73d8b956663ce124d6f2cd19b20cc524f01569d654a187aa')throw new Error('Windows answer template changed');
    const postTemplate=path.win32.join(process.resourcesPath,'customer-windows-postinstall.cmd');
    const postStat=await fs.promises.lstat(postTemplate);
    if(!postStat.isFile()||postStat.isSymbolicLink()||postStat.size>16384||createHash('sha256').update(await fs.promises.readFile(postTemplate)).digest('hex')!=='6d0a0fd90aa6582d63ecc6a3549ce595a44c125ebef1b2e32348ba6fd90553c9')throw new Error('Reviewed guest integration template required');
    await this.run(['unattended','install',record.vmId,'--script-template',template,'--post-install-template',postTemplate,'--iso',path.win32.join(this.root,'installation.iso'),
      '--user',user,'--user-password-file',passwordFile,'--admin-password-file',passwordFile,
      '--full-user-name','Aglit','--install-additions','--additions-iso',additions,'--no-install-txs',
      '--hostname','aglit-'+record.vmId.slice(0,8)+'.local','--image-index','1','--locale','en_US','--language','en-US',
      '--auxiliary-base-path',path.win32.join(folder,'Unattended-'+record.vmId+'-'+(attempt?attempt+'-':'')),'--start-vm','none'],120000,undefined,signal);
    for(const held of prior){
      if(stamp(await fs.promises.lstat(held.file))!==held.stamp||!held.bytes.equals(await fs.promises.readFile(held.file)))throw Error('Original preparation metadata changed');
      await fs.promises.unlink(held.file);
    }
    await this.recordUnattendedPreparation();
  }
  /** Inventory the real vendor output, including its uppercase Windows .CMD.
   * This can finish an interrupted, unbooted preparation without rerunning it. */
  async recordUnattendedPreparation():Promise<void>{
    const record=await this.record();
    if(!record||record.phase!=='setup')throw Error('Original guest preparation custody required');
    const folder=path.win32.join(this.root,'machines','aglit-'+record.vmId);
    const fields=new Map<string,string>();
    for(const line of (await this.run(['showvminfo',record.vmId,'--machinereadable'])).split(/\r?\n/)){
      const match=/^(UUID|CfgFile|VMState)=(".*")$/.exec(line);if(match)fields.set(match[1],JSON.parse(match[2]));
    }
    if(fields.get('UUID')!==record.vmId||fields.get('CfgFile')?.toLowerCase()!==path.win32.join(folder,'aglit-'+record.vmId+'.vbox').toLowerCase()||fields.get('VMState')!=='poweroff')
      throw Error('Original stopped preparation VM required');
    await this.directory(folder);
    for(const name of ['system.vdi','aglit-'+record.vmId+'.vbox']){
      const file=path.win32.join(folder,name),st=await fs.promises.lstat(file);
      if(!st.isFile()||st.isSymbolicLink()||st.nlink!==1||st.size>32*1024**2||(await fs.promises.realpath(file)).toLowerCase()!==file.toLowerCase())
        throw Error('Original unbooted guest preparation required');
    }
    const metadata=async(name:string,value:object)=>{
      const file=path.win32.join(folder,name),bytes=JSON.stringify(value);
      try{await fs.promises.writeFile(file,bytes,{flag:'wx'});}
      catch(error){
        if((error as NodeJS.ErrnoException).code!=='EEXIST')throw error;
        const before=await fs.promises.lstat(file);
        if(!before.isFile()||before.isSymbolicLink()||before.nlink!==1||before.size>4096||
          (await fs.promises.realpath(file)).toLowerCase()!==file.toLowerCase()||await fs.promises.readFile(file,'utf8')!==bytes)
          throw Error('Original generated preparation metadata required');
        const after=await fs.promises.lstat(file);
        if(before.dev!==after.dev||before.ino!==after.ino||before.size!==after.size||before.mtimeMs!==after.mtimeMs||before.ctimeMs!==after.ctimeMs)
          throw Error('Generated preparation metadata changed');
      }
    };
    const mediaScript=String.raw`$ErrorActionPreference='Stop';$r=[Console]::In.ReadToEnd()|ConvertFrom-Json;$settings=New-Object Xml.XmlReaderSettings;$settings.DtdProcessing=[Xml.DtdProcessing]::Prohibit;$settings.XmlResolver=$null;$reader=[Xml.XmlReader]::Create($r.config,$settings);try{$doc=New-Object Xml.XmlDocument;$doc.XmlResolver=$null;$doc.Load($reader)}finally{$reader.Dispose()};$items=@();foreach($node in $doc.SelectNodes('//*[local-name()="MediaRegistry"]//*[local-name()="Image"]')){$items+=[IO.Path]::GetFullPath([IO.Path]::Combine([IO.Path]::GetDirectoryName($r.config),[string]$node.location))};ConvertTo-Json -InputObject $items -Compress`;
    const config=path.win32.join(folder,'aglit-'+record.vmId+'.vbox');
    const media=JSON.parse(await runCustomerWindowsVerification(mediaScript,{config})) as string[];
    if(!Array.isArray(media)||media.length>5)throw new Error('Native auxiliary media unavailable');
    const files:string[]=[];
    for(const item of media){
      if(item.toLowerCase()===path.win32.join(this.root,'installation.iso').toLowerCase())continue;
      if(path.win32.dirname(item).toLowerCase()!==folder.toLowerCase())throw new Error('Foreign installation media preserved');
      const name=path.win32.basename(item);
      if(name!=='guest-additions.iso'&&!new RegExp('^Unattended-'+record.vmId+'-[A-Za-z0-9._-]+\\.(viso|iso|img)$').test(name))throw new Error('Generated media scope changed');
      files.push(name);
    }
    await metadata('native-auxiliary-media.json',{vmId:record.vmId,files});
    await this.verifyVm(record);
    const staging:{name:string;sha256:string}[]=[];
    for(const name of await fs.promises.readdir(folder)){
      if(!name.startsWith('Unattended-'+record.vmId+'-'))continue;
      if(!/\.(xml|cmd|viso|iso|img)$/i.test(name))throw new Error('Unknown generated answer staging preserved');
      const file=path.win32.join(folder,name);const st=await fs.promises.lstat(file);
      if(!st.isFile()||st.isSymbolicLink()||st.nlink!==1||(await fs.promises.realpath(file)).toLowerCase()!==file.toLowerCase())throw new Error('Canonical answer staging required');
      const hash=createHash('sha256');for await(const bytes of fs.createReadStream(file))hash.update(bytes);
      staging.push({name,sha256:hash.digest('hex')});
    }
    if(!staging.length||staging.length>8)throw new Error('Bounded generated answer staging required');
    await metadata('native-staging-files.json',{vmId:record.vmId,files:staging});
  }
  /** Called only after a live guest enrollment and integration proof. No arbitrary paths. */
  async retireAnswerMedia(signal?:AbortSignal):Promise<void>{
    const record=await this.ownerRecord();const folder=path.win32.join(this.root,'machines','aglit-'+record.vmId);
    const ledgerFile=path.win32.join(folder,'native-staging-files.json');const ledgerStat=await fs.promises.lstat(ledgerFile);
    if(!ledgerStat.isFile()||ledgerStat.isSymbolicLink()||ledgerStat.nlink!==1||ledgerStat.size>4096)throw new Error('Private answer staging ledger required');
    const ledger=JSON.parse(await fs.promises.readFile(ledgerFile,'utf8'));
    if(!ledger||Object.keys(ledger).sort().join(',')!=='files,vmId'||ledger.vmId!==record.vmId||!Array.isArray(ledger.files)||ledger.files.length>8)throw new Error('Original answer staging ledger required');
    for(const entry of ledger.files){
      if(!entry||Object.keys(entry).sort().join(',')!=='name,sha256'||typeof entry.name!=='string'||!new RegExp('^Unattended-'+record.vmId+'-[A-Za-z0-9._-]+\\.(xml|cmd|viso|iso|img)$','i').test(entry.name)||typeof entry.sha256!=='string'||! /^[a-f0-9]{64}$/.test(entry.sha256))throw new Error('Exact generated answer staging required');
      const file=path.win32.join(folder,entry.name);const st=await fs.promises.lstat(file);
      if(!st.isFile()||st.isSymbolicLink()||st.nlink!==1||(await fs.promises.realpath(file)).toLowerCase()!==file.toLowerCase())throw new Error('Foreign staging preserved');
      const hash=createHash('sha256');for await(const bytes of fs.createReadStream(file))hash.update(bytes);
      if(hash.digest('hex')!==entry.sha256)throw new Error('Modified staging preserved');
    }
    const script=String.raw`$ErrorActionPreference='Stop';$r=[Console]::In.ReadToEnd()|ConvertFrom-Json;$settings=New-Object Xml.XmlReaderSettings;$settings.DtdProcessing=[Xml.DtdProcessing]::Prohibit;$settings.XmlResolver=$null;$reader=[Xml.XmlReader]::Create($r.config,$settings);try{$doc=New-Object Xml.XmlDocument;$doc.XmlResolver=$null;$doc.Load($reader)}finally{$reader.Dispose()};$images=@{};foreach($node in $doc.SelectNodes('//*[local-name()="MediaRegistry"]//*[local-name()="Image"]')){$p=[IO.Path]::GetFullPath([IO.Path]::Combine([IO.Path]::GetDirectoryName($r.config),[string]$node.location));if(@($r.files)-icontains $p){$images[$node.uuid]=$p}};$out=@();foreach($controller in $doc.SelectNodes('//*[local-name()="StorageController"]')){foreach($attachment in $controller.SelectNodes('./*[local-name()="AttachedDevice"]')){$image=$attachment.SelectSingleNode('./*[local-name()="Image"]');if($image -and $images.ContainsKey([string]$image.uuid)){if($attachment.type -ne 'DVD'){throw 'Exact answer DVD required'};$out+=[pscustomobject]@{controller=[string]$controller.name;port=[int]$attachment.port;device=[int]$attachment.device;file=$images[[string]$image.uuid]}}}};ConvertTo-Json -InputObject $out -Compress`;
    const media=ledger.files.filter((entry:{name:string})=>/\.(viso|iso|img)$/.test(entry.name)).map((entry:{name:string})=>path.win32.join(folder,entry.name));
    const attachments=JSON.parse(await runCustomerWindowsVerification(script,{config:path.win32.join(folder,'aglit-'+record.vmId+'.vbox'),files:media}));
    if(!Array.isArray(attachments)||attachments.length>4)throw new Error('Answer media attachment proof unavailable');
    for(const item of attachments){
      if(!item||typeof item.controller!=='string'||!['SATA','IDE'].includes(item.controller)||!Number.isInteger(item.port)||item.port<0||item.port>3||!Number.isInteger(item.device)||item.device<0||item.device>1||!media.includes(item.file))throw new Error('Exact answer media attachment required');
      await this.run(['storageattach',record.vmId,'--storagectl',item.controller,'--port',String(item.port),'--device',String(item.device),'--type','dvddrive','--medium','none'],30000,undefined,signal);
    }
    for(const file of media)await this.run(['closemedium','dvd',file],30000,undefined,signal);
    // Keep the verified additions ISO and Windows installation ISO, never the
    // generated credential-bearing answers. Recheck the VM boundary first.
    const auxiliaryFile=path.win32.join(folder,'native-auxiliary-media.json');
    await fs.promises.writeFile(auxiliaryFile,JSON.stringify({vmId:record.vmId,files:['guest-additions.iso']}));
    await this.verifyVm(record);
    for(const entry of ledger.files)await fs.promises.unlink(path.win32.join(folder,entry.name));
    await fs.promises.writeFile(ledgerFile,JSON.stringify({vmId:record.vmId,files:[]}));
  }
  async ownerRecord():Promise<Readonly<CustomerWindowsGuestRecord>> {
    const record=await this.record();if(!record||record.phase!=='setup')throw new Error('Owned Windows mini computer required');
    await this.verifyVm(record);return Object.freeze({...record});
  }
  async ownedPaths():Promise<{root:string;machine:string;image:string}> {
    const record=await this.ownerRecord();return{root:this.root,machine:path.win32.join(this.root,'machines','aglit-'+record.vmId),image:path.win32.join(this.root,'installation.iso')};
  }
  /** Private native adapter only; main IPC never exposes command/arguments. */
  async guestControl(args:readonly string[],input?:Buffer,timeout=30000,signal?:AbortSignal):Promise<string> {
    const record=await this.ownerRecord();
    if(args.length<1||!['run','start','copyto','mkdir','rm'].includes(args[0]))throw new Error('Fixed guest operation required');
    return this.run(['--nologo','guestcontrol',record.vmId,...args],timeout,input,signal);
  }
  async savedState(): Promise<{state:'new'|'creating'|'setup';vmId?:string}> {
    const record = await this.record();
    return record ? {state:record.phase,vmId:record.vmId} : {state:'new'};
  }
  async inspect(): Promise<{ state: 'new' | 'creating' | 'setup'; vmId?: string; runtime?: 'running' | 'stopped' }> {
    const record = await this.record();
    if (!record) return { state: 'new' };
    if (record.phase === 'creating') return { state: 'creating', vmId: record.vmId };
    const info = await this.verifyVm(record);
    // Presentation only: authority-sensitive shutdown checks use readResources()
    // whose stopped predicate requires the exact native poweroff state.
    return { state: 'setup', vmId: record.vmId, runtime: info === 'running' ? 'running' : 'stopped' };
  }
  private async verifyVm(record: CustomerWindowsGuestRecord, requireInitialAudio = false): Promise<string> {
    const raw = await this.run(['showvminfo', record.vmId, '--machinereadable']);
    const fields = new Map<string,string>();
    for (const line of raw.split(/\r?\n/)) {
      const match = /^(UUID|CfgFile|VMState|audio|audio_out|audio_in)=(".*")$/.exec(line);
      if (match) fields.set(match[1], JSON.parse(match[2]));
    }
    const expected = path.win32.join(this.root,'machines','aglit-'+record.vmId,'aglit-'+record.vmId+'.vbox');
    if (fields.get('UUID') !== record.vmId || fields.get('CfgFile')?.toLowerCase() !== expected.toLowerCase())
      throw new Error('Exact locally enrolled VM required');
    // Only newly created guests must satisfy this initial profile. Do not rewrite
    // an existing VM's devices or invalidate its resource-custody journal.
    if (requireInitialAudio && (fields.get('audio') !== 'was' || fields.get('audio_out') !== 'on' || fields.get('audio_in') !== 'off'))
      throw new Error('New Windows guest requires speaker output with host microphone capture disabled');
    const folder = path.win32.dirname(expected);
    await this.directory(folder);
    for (const file of [expected, path.win32.join(folder,'system.vdi'), path.win32.join(this.root,'installation.iso')]) {
      const st = await fs.promises.lstat(file);
      if (!st.isFile() || st.isSymbolicLink() || st.nlink !== 1 || (await fs.promises.realpath(file)).toLowerCase() !== file.toLowerCase())
        throw new Error('Canonical private VM files required');
    }
    let auxiliary:string[]=[];
    const auxiliaryFile=path.win32.join(folder,'native-auxiliary-media.json');
    if(fs.existsSync(auxiliaryFile)){
      const stat=await fs.promises.lstat(auxiliaryFile);if(!stat.isFile()||stat.isSymbolicLink()||stat.nlink!==1||stat.size>4096)throw new Error('Private auxiliary media record required');
      const list=JSON.parse(await fs.promises.readFile(auxiliaryFile,'utf8'));
      if(!list||Object.keys(list).sort().join(',')!=='files,vmId'||list.vmId!==record.vmId||!Array.isArray(list.files)||list.files.length>4||list.files.some((name:unknown)=>typeof name!=='string'||!(/^(guest-additions\.iso|Unattended-[a-f0-9-]{36}-[A-Za-z0-9._-]+\.(viso|iso|img))$/).test(name)))throw new Error('Invalid auxiliary media');
      auxiliary=list.files.map((name:string)=>path.win32.join(folder,name));
      for(const file of auxiliary){const stat=await fs.promises.lstat(file);if(!stat.isFile()||stat.isSymbolicLink()||stat.nlink!==1||(await fs.promises.realpath(file)).toLowerCase()!==file.toLowerCase())throw new Error('Canonical auxiliary media required');}
    }
    if (await runCustomerWindowsVerification(vmBoundaryScript, { config:expected, vmId:record.vmId, disk:path.win32.join(folder,'system.vdi'), auxiliary,
      image:path.win32.join(this.root,'installation.iso'), requireInitialAudio }) !== 'bound') throw new Error('Local VM boundary changed');
    const state = fields.get('VMState');
    if (!state || !['poweroff','running','saved','paused','aborted','stuck','starting','stopping','saving','restoring'].includes(state))
      throw new Error('VM state unavailable');
    return state;
  }
  async create(_resources?: ComputerSetupResources, _signal?: AbortSignal): Promise<CustomerWindowsGuestRecord | null> {
    if (this.busy) throw new Error('Mini computer setup is already active');
    this.busy = true;
    try {
      const facts = await this.ready();
      if (await this.record()) throw new Error('Existing mini computer preserved');
      if (os.totalmem() < 8 * 1024 ** 3 || os.cpus().length < 2) throw new Error('More computer memory or processors are required');
      // Keep room for the physical desktop and already running mini computers.
      const memoryMiB = os.totalmem() >= 16 * 1024 ** 3 && os.freemem() >= 12 * 1024 ** 3 ? '8192' : '4096';
      const cpuCount = String(Math.min(4,os.cpus().length));
      const version = await this.run(['--version']);
      if (!/^7\.2\.\d+r\d+$/.test(version)) throw new Error('Verified VirtualBox 7.2 required');
      const media = await this.deps.selectWindowsImage();
      if (!media) return null;
      if (!path.win32.isAbsolute(media.path) || !/\.iso$/i.test(media.path) || !/^[a-f0-9]{64}$/.test(media.sha256))
        throw new Error('Verified Windows installation media required');
      const st = await fs.promises.lstat(media.path);
      if (!st.isFile() || st.isSymbolicLink() || st.nlink !== 1 || st.size < 1024 ** 3 || st.size > 16 * 1024 ** 3 ||
          (await fs.promises.realpath(media.path)).toLowerCase() !== media.path.toLowerCase()) throw new Error('Canonical Windows installation media required');
      const hash = createHash('sha256');
      for await (const chunk of fs.createReadStream(media.path,{highWaterMark:4*1024**2})) hash.update(chunk);
      if (hash.digest('hex') !== media.sha256) throw new Error('Windows installation media changed');
      const record: CustomerWindowsGuestRecord = { kind:'customer-windows-guest-v1', sid:facts.sid, hostBinding:facts.hostBinding,
        installationId:randomUUID(), vmId:randomUUID(), phase:'creating', imageSha256:media.sha256 };
      await this.deps.assertConsent('create-mini-computer', record.vmId);
      const capacity = await fs.promises.statfs(this.root);
      if (capacity.bavail * capacity.bsize < st.size + 64 * 1024 ** 3) throw new Error('Free more space before mini computer setup');
      await this.write(record);
      const privateImage = path.win32.join(this.root,'installation.iso');
      await fs.promises.copyFile(media.path,privateImage,fs.constants.COPYFILE_EXCL);
      const copiedHash = createHash('sha256');
      for await (const chunk of fs.createReadStream(privateImage,{highWaterMark:4*1024**2})) copiedHash.update(chunk);
      if (copiedHash.digest('hex') !== record.imageSha256) throw new Error('Windows installation media changed while copying');
      const name = 'aglit-' + record.vmId;
      const folder = path.win32.join(this.root,'machines',name);
      // Own and protect the new destination before VirtualBox writes into it.
      // VirtualBox-created folders inherit the parent ACL without protecting it,
      // which correctly fails our subsequent private-directory admission.
      await ensureCustomerWindowsPrivateDirectory(folder, true);
      await this.run(['createvm','--name',name,'--uuid',record.vmId,'--basefolder',path.win32.join(this.root,'machines'),'--ostype','Windows11_64','--register']);
      await this.directory(folder);
      await this.run(['modifyvm',record.vmId,'--memory',memoryMiB,'--cpus',cpuCount,'--hardware-uuid',record.vmId,'--system-uuid-le','on','--firmware','efi','--tpm-type','2.0',
        '--vm-execution-engine',customerWindowsExecutionEngine(facts),'--graphicscontroller','vboxsvga','--vram','128','--accelerate-3d','off',
        // A guest render endpoint is needed for WASAPI/system-audio capture.
        // Viewer microphone injection needs its own selected virtual recording
        // route; enabling VirtualBox audio-in would capture the physical host.
        '--audio-controller','hda','--audio-codec','stac9221','--audio-driver','was','--audio-enabled','on','--audio-out','on','--audio-in','off',
        '--nic1','nat','--nic2','none','--clipboard-mode','disabled','--drag-and-drop','disabled','--vrde','off','--usb','off',
        '--boot1','dvd','--boot2','disk','--boot3','none','--boot4','none']);
      await this.run(['modifynvram',record.vmId,'inituefivarstore']);
      await this.run(['modifynvram',record.vmId,'enrollmssignatures']);
      await this.run(['modifynvram',record.vmId,'enrollorclpk']);
      await this.run(['modifynvram',record.vmId,'secureboot','--enable']);
      const disk = path.win32.join(folder,'system.vdi');
      await this.run(['createmedium','disk','--filename',disk,'--size','131072','--format','VDI']);
      await this.run(['storagectl',record.vmId,'--name','SATA','--add','sata','--controller','IntelAhci','--portcount','2']);
      await this.run(['storageattach',record.vmId,'--storagectl','SATA','--port','0','--device','0','--type','hdd','--medium',disk]);
      await this.run(['storageattach',record.vmId,'--storagectl','SATA','--port','1','--device','0','--type','dvddrive','--medium',privateImage]);
      record.phase = 'setup';
      await this.verifyVm(record, true);
      await this.write(record);
      return Object.freeze({ ...record });
    } finally { this.busy = false; }
  }
  private async admitStart(): Promise<{record:CustomerWindowsGuestRecord;state:string}> {
    const record = await this.record();
    if (record) { const journal = await this.resourceJournal(record);
      if (journal) { const actual = await this.resourceSnapshot(record);
        if (journal.state !== 'settled' || JSON.stringify(journal.actualValues) !== JSON.stringify(actual.values) || journal.identitySha256 !== actual.identitySha256) throw new Error('Original resource revision is not settled'); } }
    if (!record || record.phase !== 'setup') throw new Error('Completed local VM creation required');
    const state = await this.verifyVm(record);
    if (!['poweroff','saved','running'].includes(state)) throw new Error('Mini computer needs recovery before opening');
    const imageHash = createHash('sha256');
    for await (const chunk of fs.createReadStream(path.win32.join(this.root,'installation.iso'),{highWaterMark:4*1024**2})) imageHash.update(chunk);
    if (imageHash.digest('hex') !== record.imageSha256) throw new Error('Windows installation media changed');
    if (!fs.existsSync(path.win32.join(this.root,'machines','aglit-'+record.vmId,'native-auxiliary-media.json')))
      throw new Error('Finish automatic Windows installation preparation before starting the mini computer');
    return {record,state};
  }
  /** The backend lifecycle never implies opening a native display window. */
  async startHeadless(signal:AbortSignal):Promise<void>{
    signal.throwIfAborted();const {record,state}=await this.admitStart();signal.throwIfAborted();
    if(state!=='running')await this.run(['startvm',record.vmId,'--type','headless'],60000,undefined,signal);
    if(await this.verifyVm(record)!=='running')throw Error('Original mini computer did not start');
  }
  /** Oracle's run-level wait is cancellable and has no installation deadline.
   * It is readiness only; authenticated guest enrollment still follows. */
  async waitForGuestDesktop(signal:AbortSignal):Promise<void>{
    const original=await this.ownerRecord();signal.throwIfAborted();
    const ownership=new AbortController(),combined=AbortSignal.any([signal,ownership.signal]);
    let checking=false;
    const timer=setInterval(()=>{
      if(checking||combined.aborted)return;checking=true;
      void this.ownerRecord().then(current=>{if(current.vmId!==original.vmId||current.installationId!==original.installationId||current.hostBinding!==original.hostBinding)throw Error('Original mini computer changed');})
        .catch(()=>ownership.abort()).finally(()=>{checking=false;});
    },1000);
    try{
      await this.run(['--nologo','guestcontrol',original.vmId,'waitrunlevel','desktop'],null,undefined,combined);
      combined.throwIfAborted();const current=await this.ownerRecord();
      if(current.vmId!==original.vmId||current.installationId!==original.installationId)throw Error('Original mini computer changed');
    }finally{clearInterval(timer);}
  }
  async open(display: 'separate' | 'headless' = 'separate'): Promise<void> {
    if (!['separate','headless'].includes(display)) throw Error('Known mini computer display mode required');
    const {record,state}=await this.admitStart();
    await this.deps.assertConsent('open-mini-computer', record.vmId);
    if(state!=='running'){
      await this.run(['startvm',record.vmId,'--type',display],60000);
    }else if(display==='separate'){
      // Attach only this custody's VM to the detachable native frontend.
      // This does not open VirtualBox Manager or stop the VM on detach.
      const facts=await this.ready();
      const executable=path.win32.join(facts.programFiles,'Oracle','VirtualBox','VirtualBoxVM.exe');
      const verify=executableScript.replaceAll('VBoxManage.exe','VirtualBoxVM.exe');
      if((await runCustomerWindowsVerification(verify)).toLowerCase()!==executable.toLowerCase())throw new Error('Verified mini computer viewer required');
      const env:NodeJS.ProcessEnv={};
      for(const name of ['SystemRoot','WINDIR','COMSPEC','TEMP','TMP','LOCALAPPDATA','USERPROFILE','HOMEDRIVE','HOMEPATH'])if(process.env[name])env[name]=process.env[name];
      env.PATH=path.win32.dirname(executable)+';'+path.win32.join(process.env.SystemRoot!,'System32');
      env.VBOX_USER_HOME=path.win32.join(this.root,'engine');
      await new Promise<void>((resolve,reject)=>{
        const viewer=spawn(executable,['--startvm',record.vmId,'--separate'],{env,windowsHide:false,detached:true,stdio:'ignore'});
        viewer.once('error',()=>reject(new Error('Mini computer viewer could not open')));
        viewer.once('spawn',()=>{viewer.unref();resolve();});
      });
    }
    // A launched viewer is not proof of guest desktop/model readiness.
    await this.verifyVm(record);
  }
  private async resourceSnapshot(record: CustomerWindowsGuestRecord) {
    const state = await this.verifyVm(record);
    const raw = await this.run(['showvminfo', record.vmId, '--machinereadable']);
    const value = (name: string) => { const match = new RegExp(`^${name}=([0-9]+)$`, 'm').exec(raw); if (!match) throw new Error('Actual VM resources unavailable'); return Number(match[1]); };
    const file = path.win32.join(this.root, 'machines', 'aglit-' + record.vmId, 'aglit-' + record.vmId + '.vbox');
    const identity = JSON.parse(await runCustomerWindowsVerification(resourceIdentityScript, { config: file, vmId: record.vmId }));
    if (!identity || Object.keys(identity).sort().join(',') !== 'configurationSha256,display,identitySha256' || !/^[a-f0-9]{64}$/.test(identity.configurationSha256) || !/^[a-f0-9]{64}$/.test(identity.identitySha256)) throw new Error('Native resource identity unavailable');
    const values = parseCustomerVmResources({ cpuCount: value('cpus'), memoryMiB: value('memory'), display: identity.display }, { cpuMax: 64, memoryMaxMiB: 131072 });
    const disks = await Promise.all(['system.vdi'].map(async leaf => { const st = await fs.promises.lstat(path.win32.join(path.win32.dirname(file), leaf), { bigint: true });
      if (!st.isFile() || st.nlink !== 1n) throw new Error('Original VM disk required');
      return [st.dev, st.ino, st.size, st.mode, st.mtimeNs, st.ctimeNs].map(String); }));
    return { state, values, identitySha256: identity.identitySha256 as string, configurationSha256: identity.configurationSha256 as string, disks };
  }
  private async resourceJournal(record: CustomerWindowsGuestRecord) {
    const file = path.win32.join(this.root, 'resources.json');
    try {
      const st = await fs.promises.lstat(file);
      if (!st.isFile() || st.isSymbolicLink() || st.nlink !== 1 || st.size > 8192) throw new Error('Private resource journal required');
      const value = JSON.parse(await fs.promises.readFile(file, 'utf8'));
      if (!value || Object.keys(value).sort().join(',') !== 'actualValues,beforeSha256,configurationSha256,hostBinding,identitySha256,originalEnrollmentSha256,previousSha256,requested,revision,sid,state,vmId' ||
          !['beforeSha256', 'configurationSha256', 'identitySha256', 'originalEnrollmentSha256'].every(key => /^[a-f0-9]{64}$/.test(value[key])) ||
          !(value.previousSha256 === null || /^[a-f0-9]{64}$/.test(value.previousSha256)) || value.vmId !== record.vmId || value.sid !== record.sid || value.hostBinding !== record.hostBinding || !Number.isSafeInteger(value.revision) || value.revision < 1 || !['pending', 'settled', 'failed'].includes(value.state)) throw new Error('Original resource journal required');
      parseCustomerVmResources(value.requested, { cpuMax: 64, memoryMaxMiB: 131072 });
      parseCustomerVmResources(value.actualValues, { cpuMax: 64, memoryMaxMiB: 131072 });
      if (value.originalEnrollmentSha256 !== createHash('sha256').update(JSON.stringify(record)).digest('hex')) throw new Error('Original resource enrollment changed');
      return value;
    } catch (error) { if ((error as NodeJS.ErrnoException).code === 'ENOENT') return null; throw error; }
  }
  async readResources(): Promise<CustomerVmResourceState> {
    const record = await this.ownerRecord(); const actual = await this.resourceSnapshot(record); const journal = await this.resourceJournal(record);
    if (journal?.state === 'settled' && (JSON.stringify(journal.actualValues) !== JSON.stringify(actual.values) || journal.identitySha256 !== actual.identitySha256)) throw new Error('Original resource revision changed');
    return { values: actual.values, limits: { ...customerVmResourceLimits(os.cpus().length, os.totalmem()), memoryMinMiB: 4096 }, stopped: actual.state === 'poweroff',
      editable: !this.busy && actual.state === 'poweroff' && (!journal || journal.state === 'settled'), revision: journal?.revision ?? 0 };
  }
  /** Lifecycle presentation preserves saved/paused distinctions; resource editing still requires poweroff. */
  async readControlState(): Promise<'running' | 'stopped' | 'unavailable'> {
    const record = await this.ownerRecord();
    const actual = await this.resourceSnapshot(record), journal = await this.resourceJournal(record);
    if (journal && (journal.state !== 'settled' || journal.identitySha256 !== actual.identitySha256 ||
        JSON.stringify(journal.actualValues) !== JSON.stringify(actual.values))) throw Error('Original resource revision changed');
    return actual.state === 'running' ? 'running' : ['poweroff', 'saved'].includes(actual.state) ? 'stopped' : 'unavailable';
  }
  /** Main-only update admission; never changes VM state, files or resource journals. */
  async readUpdatePreservation() {
    if (this.busy) throw new Error('Finish the current VM operation before updating');
    const owner = await this.ownerRecord(), actual = await this.resourceSnapshot(owner);
    const journal = await this.resourceJournal(owner);
    if (!['running','poweroff','saved','paused'].includes(actual.state)) throw new Error('Original VM remains busy');
    if (journal && (journal.state !== 'settled' || JSON.stringify(journal.actualValues) !== JSON.stringify(actual.values) ||
        journal.identitySha256 !== actual.identitySha256)) throw new Error('Resolve the original resource transaction before updating');
    const current = path.win32.join(this.root, 'current.json'), resources = path.win32.join(this.root, 'resources.json');
    const ownerBytes = await fs.promises.readFile(current);
    if (JSON.stringify(JSON.parse(ownerBytes.toString())) !== JSON.stringify(owner) ||
        JSON.stringify(await this.ownerRecord()) !== JSON.stringify(owner) || this.busy) throw new Error('Original native owner changed');
    const resourceBytes = journal ? await fs.promises.readFile(resources) : null;
    if (resourceBytes && JSON.stringify(JSON.parse(resourceBytes.toString())) !== JSON.stringify(journal))
      throw new Error('Original resource transaction changed');
    return Object.freeze({kind: 'aglit-current-customer-update-preservation-v1' as const, owner,
      ownerSha256: createHash('sha256').update(ownerBytes).digest('hex'),
      resourceJournalSha256: resourceBytes ? createHash('sha256').update(resourceBytes).digest('hex') : null,
      configurationSha256: actual.configurationSha256, powerState: actual.state, diskFileId: actual.disks[0][1]});
  }
  async saveResources(value: unknown): Promise<CustomerVmResourceState> {
    const requested = parseCustomerVmResources(value, { ...customerVmResourceLimits(os.cpus().length, os.totalmem()), memoryMinMiB: 4096 });
    if (this.busy) throw new Error('Finish the current VM operation first');
    this.busy = true;
    try {
      const record = await this.ownerRecord(); const before = await this.resourceSnapshot(record); const previous = await this.resourceJournal(record);
      if (before.state !== 'poweroff' || (previous && previous.state !== 'settled')) throw new Error('Stopped original VM and settled resources required');
      if (previous && (previous.identitySha256 !== before.identitySha256 || JSON.stringify(previous.actualValues) !== JSON.stringify(before.values))) throw new Error('Original resource revision changed');
      const journal = { vmId: record.vmId, sid: record.sid, hostBinding: record.hostBinding, revision: (previous?.revision ?? 0) + 1,
        previousSha256: previous ? createHash('sha256').update(JSON.stringify(previous)).digest('hex') : null,
        identitySha256: before.identitySha256, configurationSha256: before.configurationSha256, beforeSha256: before.configurationSha256, actualValues: before.values,
        originalEnrollmentSha256: createHash('sha256').update(JSON.stringify(record)).digest('hex'), requested, state: 'pending' };
      const file = path.win32.join(this.root, 'resources.json');
      const publish = async () => { const temp = path.win32.join(this.root, randomUUID() + '.tmp');
        await fs.promises.writeFile(temp, JSON.stringify(journal), { flag: 'wx', mode: 0o600 }); await fs.promises.rename(temp, file); };
      await publish();
      try {
        await this.run(['modifyvm', record.vmId, '--cpus', String(requested.cpuCount), '--memory', String(requested.memoryMiB)]);
        // VBoxManage removes this exact key when no value argument is supplied.
        await this.run(['setextradata', record.vmId, 'VBoxInternal2/EfiGraphicsResolution',
          ...(requested.display ? [`${requested.display.width}x${requested.display.height}`] : [])]);
        const after = await this.resourceSnapshot(record);
        if (after.state !== 'poweroff' || after.identitySha256 !== before.identitySha256 || JSON.stringify(after.disks) !== JSON.stringify(before.disks) ||
            JSON.stringify(after.values) !== JSON.stringify(requested)) throw new Error('Original VM resource readback differs');
        journal.actualValues = after.values; journal.configurationSha256 = after.configurationSha256; journal.state = 'settled'; await publish();
      } catch (error) { journal.state = 'failed'; await publish(); throw error; }
    } finally { this.busy = false; }
    return this.readResources();
  }
  async stop(beforeStop?: () => Promise<unknown>): Promise<void> {
    const record = await this.record();
    if (!record || record.phase !== 'setup' || await this.verifyVm(record) !== 'running') throw new Error('Running enrolled mini computer required');
    await this.deps.assertConsent('stop-mini-computer', record.vmId);
    if (beforeStop) {
      await beforeStop();
      if (JSON.stringify(await this.record()) !== JSON.stringify(record) || await this.verifyVm(record) !== 'running') throw new Error('Original VM changed before stop');
    }
    await this.run(['controlvm',record.vmId,'acpipowerbutton']);
  }
}

/** Public native transport surface, shared by customer VM engines. */
export type CustomerWindowsCustody=Omit<Pick<CustomerWindowsGuestCustody,keyof CustomerWindowsGuestCustody>,'startHeadless'|'waitForGuestDesktop'|'open'>&{open:(display?:'separate'|'headless',signal?:AbortSignal)=>Promise<void>}&Partial<Pick<CustomerWindowsGuestCustody,'startHeadless'|'waitForGuestDesktop'>>&{canResumeCreation?:()=>Promise<boolean>;hasPreparedInstallation?:()=>Promise<boolean>;deleteComputer?:()=>Promise<void>;developmentInstallerConsole?:()=>Promise<CustomerWindowsInstallerConsoleContext>;readDisk?:()=>Promise<{bytes:number;identifier:string}>;expandDisk?:(targetBytes:number,expected:{bytes:number;identifier:string},signal?:AbortSignal)=>Promise<void>;assertNeverCreated?:()=>Promise<void>;powerState?:()=>Promise<'running'|'stopped'|'suspended'|'unavailable'>;save?:(beforeSave?:()=>Promise<unknown>)=>Promise<void>;growDisk?:(additionalBytes:number,signal:AbortSignal)=>Promise<void>;ownerMetadata?:()=>Promise<Readonly<CustomerWindowsGuestRecord>>;runGuestProgram?:(user:CustomerWindowsGuestUser,passwordFile:string,source:string,data:object,scope:{guestHardwareId:string;guestSid:string|null},timeout:number,signal?:AbortSignal)=>Promise<string>;openDevelopmentRelay?:(user:CustomerWindowsGuestUser,passwordFile:string)=>Promise<import('node:child_process').ChildProcessByStdio<import('node:stream').Writable,import('node:stream').Readable,import('node:stream').Readable|null>>;openUiRelay?:(user:CustomerWindowsGuestUser,passwordFile:string)=>Promise<import('node:child_process').ChildProcessByStdio<import('node:stream').Writable,import('node:stream').Readable,import('node:stream').Readable|null>>};
