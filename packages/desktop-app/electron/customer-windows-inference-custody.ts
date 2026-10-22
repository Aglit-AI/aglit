import fs from 'node:fs';
import path from 'node:path';
import {createCustomerWindowsNativeVerifier} from '../api/src/services/user/customer-windows-owner-verifier';
import {randomUUID,generateKeyPairSync,createPrivateKey,createPublicKey,sign} from 'node:crypto';
import {readCustomerWindowsGuestLocalOwner,type CustomerWindowsGuestLocalOwner} from '../api/src/services/user/customer-windows-guest-local-owner';
export interface CustomerWindowsProtectedStorage {isEncryptionAvailable():boolean;encryptString(value:string):Buffer;decryptString(value:Buffer):string}

const privateProof=String.raw`
$ErrorActionPreference='Stop'
[Console]::InputEncoding=[Text.UTF8Encoding]::new($false,$true);[Console]::OutputEncoding=[Text.UTF8Encoding]::new($false)
$script:hardware=$null
function ProvePrivatePath($r){
if(!$r -or (@($r.PSObject.Properties.Name|Sort-Object)-join ',') -cne 'action,created,directory,file,owner,profile' -or $r.action -cnotin @('prove','home','sqlite') -or $r.created -isnot [bool] -or $r.directory -isnot [bool]){throw 'Closed native private path proof required'}
if($r.action -ceq 'home' -and ($r.file -cne $r.profile -or !$r.directory -or $r.created)){throw 'Fixed native user home proof required'}
if($r.action -ceq 'sqlite' -and ($r.directory -or $r.created -or [IO.Path]::GetDirectoryName($r.file) -ine $r.profile -or [IO.Path]::GetFileName($r.file) -cnotin @('storage-v2.sqlite','storage-v2.sqlite-wal','storage-v2.sqlite-shm'))){throw 'Fixed native SQLite file required'}
$sid=[Security.Principal.WindowsIdentity]::GetCurrent().User
if(!$script:hardware){$computer=Get-CimInstance Win32_ComputerSystem -OperationTimeoutSec 3;if($computer.Model -cne 'VirtualBox' -and !($computer.Model -ceq 'Virtual Machine' -and $computer.Manufacturer -ceq 'Microsoft Corporation')){throw 'Native Windows guest required'};$script:hardware=(Get-CimInstance Win32_ComputerSystemProduct -OperationTimeoutSec 3).UUID.ToLowerInvariant()}
if($script:hardware -cne $r.owner.guestHardwareId -or $sid.Value -cne $r.owner.guestSid){throw 'Native Windows guest required'}
$profile=Join-Path ([Environment]::GetFolderPath('LocalApplicationData')) 'Aglit Customer Guest\profile'
if($profile -ine $r.profile){throw 'Exact native guest profile required'}
$item=Get-Item -LiteralPath $r.file -Force
if($item.PSIsContainer -ne [bool]$r.directory -or ($item.Attributes -band [IO.FileAttributes]::ReparsePoint)){throw 'Canonical private guest path required'}
if($r.created){
 if($r.directory){$acl=New-Object Security.AccessControl.DirectorySecurity}else{$acl=New-Object Security.AccessControl.FileSecurity}
 $acl.SetOwner($sid);$acl.SetAccessRuleProtection($true,$false)
 foreach($who in @($sid,(New-Object Security.Principal.SecurityIdentifier('S-1-5-18')))){
  if($r.directory){$acl.AddAccessRule((New-Object Security.AccessControl.FileSystemAccessRule($who,'FullControl','ContainerInherit,ObjectInherit','None','Allow')))}else{$acl.AddAccessRule((New-Object Security.AccessControl.FileSystemAccessRule($who,'FullControl','Allow')))}
 }
 Set-Acl -LiteralPath $r.file -AclObject $acl
}
$acl=Get-Acl -LiteralPath $r.file
if($acl.GetOwner([Security.Principal.SecurityIdentifier]).Value -ne $sid.Value -or (!$acl.AreAccessRulesProtected -and $r.action -cne 'sqlite')){throw 'Private native guest path required'}
foreach($rule in $acl.GetAccessRules($true,$true,[Security.Principal.SecurityIdentifier])){if($rule.AccessControlType -ne 'Allow' -or $rule.IdentityReference.Value -notin @($sid.Value,'S-1-5-18')){throw 'Private native guest path required'}}
if($r.action -ceq 'home'){return [Environment]::GetFolderPath('UserProfile')}
return 'private'
}
while($null -ne ($line=[Console]::In.ReadLine())){
 try{if($line.Length -gt 16384){throw 'Bounded native proof required'};$r=$line|ConvertFrom-Json;$value=ProvePrivatePath $r;[Console]::Out.WriteLine((@{value=$value}|ConvertTo-Json -Compress))}
 catch{[Console]::Out.WriteLine('{"error":"native_private_path"}')}
 [Console]::Out.Flush()
}
`;
const privateVerifier=createCustomerWindowsNativeVerifier(privateProof);
/** Guest-only native capability. No renderer-selected paths or claimed OS principals. */
export class CustomerWindowsInferenceCustody {
 private readonly homes=new Set<string>();
 constructor(readonly profile:string,readonly owner:Readonly<CustomerWindowsGuestLocalOwner>){this.assertOwner();this.prove(profile,true);}
 assertOwner():void{
  const current=readCustomerWindowsGuestLocalOwner();
  if(!current||JSON.stringify(current)!==JSON.stringify(this.owner))throw new Error('Original Windows guest model owner required');
 }
 prove(file:string,directory:boolean,created=false,database=false):void{
  this.assertOwner();
  if(database&&(directory||created||path.win32.dirname(file).toLowerCase()!==this.profile.toLowerCase()||!['storage-v2.sqlite','storage-v2.sqlite-wal','storage-v2.sqlite-shm'].includes(path.win32.basename(file))))throw Error('Fixed native SQLite file required');
  if(process.platform!=='win32'||process.env.AGLIT_LOCAL_GUEST!=='1'||!path.win32.isAbsolute(file)||/[\r\n]/.test(file))throw new Error('Private Windows guest model path required');
  const st=fs.lstatSync(file);
  if(st.isSymbolicLink()||(directory?!st.isDirectory():!st.isFile()||st.nlink!==1)||fs.realpathSync(file).toLowerCase()!==file.toLowerCase())throw new Error('Canonical Windows guest model path required');
  const systemRoot=process.env.SystemRoot;if(!systemRoot||!/^[A-Za-z]:\\[^\r\n]+$/.test(systemRoot))throw new Error('Native Windows system required');
  // SQLite creates WAL/SHM with inherited Windows ACLs. Their effective rules
  // must still allow only this native owner and SYSTEM; the independently
  // reverified profile remains protected. Credentials retain explicit ACLs.
  try{const result=privateVerifier.read(JSON.stringify({action:database?'sqlite':'prove',profile:this.profile,owner:this.owner,file,directory,created})) as {value?:unknown};if(!result||Object.keys(result).join(',')!=='value'||result.value!=='private')throw Error();}catch{throw new Error('Private native Windows model ownership unavailable');}
 }
 directory(parent:string,name:string):string{
  this.assertOwner();if(!/^[A-Za-z0-9._-]{1,96}$/.test(name)||name==='.'||name==='..'||!this.within(parent))throw new Error('Scoped native model directory required');
  this.prove(parent,true);const file=path.win32.join(parent,name);let created=false;
  try{fs.mkdirSync(file);created=true;}catch(error){if((error as NodeJS.ErrnoException).code!=='EEXIST')throw error;}
  this.prove(file,true,created);return file;
 }
 private within(file:string){const rel=path.win32.relative(this.profile,file);return rel===''||(!rel.startsWith('..')&&!path.win32.isAbsolute(rel));}
 writeNew(file:string,bytes:Buffer):void{
  this.assertOwner();if(!this.within(file))throw new Error('Scoped model file required');this.prove(path.win32.dirname(file),true);
  fs.writeFileSync(file,bytes,{flag:'wx'});this.prove(file,false,true);
 }
 read(file:string,maximum:number):Buffer{
  this.assertOwner();this.prove(path.win32.dirname(file),true);this.prove(file,false);
  const before=fs.lstatSync(file);if(before.size<1||before.size>maximum)throw new Error('Bounded private model file required');
  const fd=fs.openSync(file,'r');let bytes:Buffer|undefined;
  try{const st=fs.fstatSync(fd);if(st.ino!==before.ino||st.dev!==before.dev||st.size!==before.size)throw Error();bytes=Buffer.alloc(st.size);let offset=0;while(offset<bytes.length){const n=fs.readSync(fd,bytes,offset,bytes.length-offset,offset);if(!n)throw Error();offset+=n;}const after=fs.fstatSync(fd);const current=fs.lstatSync(file);if(after.size!==st.size||after.mtimeMs!==st.mtimeMs||after.ctimeMs!==st.ctimeMs||current.ino!==st.ino||current.dev!==st.dev)throw Error();this.prove(file,false);return bytes;}catch{bytes?.fill(0);throw new Error('Private Windows model file changed');}finally{fs.closeSync(fd);}
 }
 replacePrivate(file:string,bytes:Buffer):void{
  this.assertOwner();this.prove(path.win32.dirname(file),true);this.prove(file,false);
  const temp=path.win32.join(path.win32.dirname(file),'aglit-native-'+randomUUID()+'.tmp');
  try{fs.writeFileSync(temp,bytes,{flag:'wx'});this.prove(temp,false,true);this.assertOwner();this.prove(file,false);fs.renameSync(temp,file);this.prove(file,false);}finally{if(fs.existsSync(temp)){this.prove(temp,false);fs.unlinkSync(temp);}}
 }
 nativeUserHome():string{
  this.assertOwner();this.prove(this.profile,true);
  let home:string;try{const result=privateVerifier.read(JSON.stringify({action:'home',profile:this.profile,owner:this.owner,file:this.profile,directory:true,created:false})) as {value?:unknown};if(!result||Object.keys(result).join(',')!=='value'||typeof result.value!=='string')throw Error();home=result.value;}catch{throw new Error('Native guest user home unavailable');}
  if(!path.win32.isAbsolute(home)||/[\r\n]/.test(home)||fs.realpathSync(home).toLowerCase()!==home.toLowerCase())throw new Error('Canonical native guest user home required');return home;
 }
 createAccountLease(credential:Buffer):string{
  const root=this.directory(this.profile,'windows-model-inference');const home=path.win32.join(root,'account-'+randomUUID());
  this.assertOwner();this.prove(root,true);fs.mkdirSync(home);const created=fs.lstatSync(home);
  try{this.prove(home,true,true);}catch(error){const current=fs.lstatSync(home);if(current.ino===created.ino&&current.dev===created.dev&&current.isDirectory()&&!current.isSymbolicLink()&&fs.readdirSync(home).length===0)fs.rmdirSync(home);throw error;}
  const auth=path.win32.join(home,'auth.json');let fd:number|undefined;let owned:fs.Stats|undefined;
  // Capture the exclusive file handle's identity before writing. A failed write
  // retires only that file, never a later replacement at the same pathname.
  try{fd=fs.openSync(auth,'wx');owned=fs.fstatSync(fd);fs.writeFileSync(fd,credential);fs.closeSync(fd);fd=undefined;this.prove(auth,false,true);this.homes.add(home.toLowerCase());return home;}
  catch(error){if(fd!==undefined){try{fs.closeSync(fd);}catch{}fd=undefined;}this.assertOwner();this.prove(home,true);const current=fs.lstatSync(home);if(current.ino!==created.ino||current.dev!==created.dev)throw error;const entries=fs.readdirSync(home);if(entries.length===0){fs.rmdirSync(home);}else if(owned&&entries.length===1&&entries[0]==='auth.json'){const st=fs.lstatSync(auth);if(st.ino===owned.ino&&st.dev===owned.dev&&st.isFile()&&!st.isSymbolicLink()&&st.nlink===1&&fs.realpathSync(auth).toLowerCase()===auth.toLowerCase()){fs.unlinkSync(auth);fs.rmdirSync(home);}}throw error;}
 }
 verifyProtectedLocalAccountHome=(home:string):string|null=>{
  try{this.assertOwner();if(!this.homes.has(home.toLowerCase()))return null;this.prove(path.win32.dirname(home),true);this.prove(home,true);this.prove(path.win32.join(home,'auth.json'),false);return home;}catch{return null;}
 };
 removeAccountLease(home:string):void{
  this.assertOwner();if(!this.homes.has(home.toLowerCase())||!this.verifyProtectedLocalAccountHome(home))throw new Error('Owned Windows account lease required');
  // Only this process's private software-owned temporary account home is retired.
  fs.rmSync(home,{recursive:true});this.homes.delete(home.toLowerCase());
 }
 signer(storage:CustomerWindowsProtectedStorage,fleetPublicKeys:readonly string[]){
  this.assertOwner();if(!storage.isEncryptionAvailable()||!fleetPublicKeys.length)throw new Error('Protected Windows model signer required');
  const root=this.directory(this.profile,'windows-model-signer');const file=path.win32.join(root,'inference-rsa.dpapi');
  if(!fs.existsSync(file)){
   if(fs.readdirSync(root).length)throw new Error('Existing signer identity preserved');
   const pair=generateKeyPairSync('rsa',{modulusLength:3072});const pem=pair.privateKey.export({format:'pem',type:'pkcs8'}).toString();
   const encrypted=storage.encryptString(JSON.stringify({kind:'customer-windows-inference-signer-v1',owner:this.owner,pem}));try{this.writeNew(file,encrypted);}finally{encrypted.fill(0);}
  }
  const bytes=this.read(file,32768);let key:ReturnType<typeof createPrivateKey>|undefined;
  try{const record=JSON.parse(storage.decryptString(bytes));if(!record||Object.keys(record).sort().join(',')!=='kind,owner,pem'||record.kind!=='customer-windows-inference-signer-v1'||JSON.stringify(record.owner)!==JSON.stringify(this.owner)||typeof record.pem!=='string')throw Error();key=createPrivateKey(record.pem);if(key.asymmetricKeyType!=='rsa'||(key.asymmetricKeyDetails?.modulusLength??0)<3072)throw Error();const der=createPublicKey(key).export({format:'der',type:'spki'});for(const fleet of fleetPublicKeys)if(createPublicKey(fleet).export({format:'der',type:'spki'}).equals(der))throw Error();}catch{throw new Error('Exclusive Windows model signer required');}finally{bytes.fill(0);}
  const publicKey=createPublicKey(key!).export({format:'pem',type:'spki'}).toString();
  return{publicKey,sign:(canonical:string)=>{this.assertOwner();if(!key)throw new Error('Windows model signer revoked');return sign('RSA-SHA256',Buffer.from(canonical),key);},dispose:()=>{key=undefined;}};
 }
}
