import {execFile,spawn} from 'node:child_process';
import {promisify} from 'node:util';
import {isIP} from 'node:net';
import {customerGuestSshOptions,shellQuote,type CustomerGuestSshConnectionOptions} from './customer-guest-ssh-options';
import type {GuestDiskGeometry} from './customer-mac-disk-growth';
const execute=promisify(execFile);
const denied=()=>Error('Original guest disk maintenance is unavailable');
export type OriginalGuestDiskTransport={options:Readonly<CustomerGuestSshConnectionOptions&{sshUser:string}>;address:string;guestUuid:string;assertLive():Promise<void>};
function destination(t:OriginalGuestDiskTransport){if(t.options.sshUser!=='admin'||isIP(t.address)!==4||!/^[a-f0-9-]{36}$/i.test(t.guestUuid))throw denied();return'admin@'+t.address}
async function nativePlist(bytes:Buffer):Promise<any>{return new Promise((resolve,reject)=>{const child=spawn('/usr/bin/plutil',['-convert','json','-o','-','-'],{stdio:['pipe','pipe','pipe']});let output=Buffer.alloc(0),bad=false;child.stdout.on('data',b=>{if(output.length+b.length>1024**2)bad=true;else output=Buffer.concat([output,b])});child.stderr.resume();child.once('error',()=>reject(denied()));child.once('close',code=>{if(code!==0||bad)return reject(denied());try{resolve(JSON.parse(output.toString()))}catch{reject(denied())}});child.stdin.on('error',()=>reject(denied()));child.stdin.end(bytes)})}
async function readGuest(t:OriginalGuestDiskTransport,command:string){await t.assertLive();let bytes:Buffer;try{bytes=(await execute('/usr/bin/ssh',[...customerGuestSshOptions(t.options),destination(t),command],{encoding:'buffer',timeout:30000,maxBuffer:1024**2})).stdout}catch{throw denied()}await t.assertLive();return bytes}
async function observe(t:OriginalGuestDiskTransport,args:string[]){return nativePlist(await readGuest(t,args.map(shellQuote).join(' ')))}
export async function readOriginalGuestDisk(t:OriginalGuestDiskTransport):Promise<GuestDiskGeometry>{
 const hardware=(await readGuest(t,'/usr/sbin/ioreg -rd1 -c IOPlatformExpertDevice -a | /usr/bin/plutil -extract 0.IOPlatformUUID raw -o - -')).toString().trim();if(hardware.toLowerCase()!==t.guestUuid.toLowerCase())throw denied();
 const reference=(await readGuest(t,'/usr/sbin/diskutil info -plist / | /usr/bin/plutil -extract APFSContainerReference raw -o - -')).toString().trim();if(!/^disk[0-9]+$/.test(reference))throw denied();
 const list=await observe(t,['/usr/sbin/diskutil','apfs','list','-plist',reference]);if(list.Containers?.length!==1)throw denied();const c=list.Containers[0],store=c.PhysicalStores?.[0]?.DeviceIdentifier;
 if(c.PhysicalStores?.length!==1||typeof store!=='string'||!/^disk[0-9]+s[0-9]+$/.test(store)||!/^[a-f0-9-]{36}$/i.test(c.APFSContainerUUID)||!Number.isSafeInteger(c.CapacityCeiling))throw denied();
 const size=(await readGuest(t,'/usr/sbin/diskutil info -plist '+shellQuote(store.replace(/s[0-9]+$/,''))+' | /usr/bin/plutil -extract TotalSize raw -o - -')).toString().trim(),diskBytes=Number(size);if(!/^[0-9]{1,16}$/.test(size)||!Number.isSafeInteger(diskBytes)||diskBytes<=c.CapacityCeiling)throw denied();
 const volumes=c.Volumes.map((v:any)=>({uuid:String(v.APFSVolumeUUID).toUpperCase(),roles:Array.isArray(v.Roles)?[...v.Roles].sort():[]})).sort((a:any,b:any)=>a.uuid.localeCompare(b.uuid));
 if(!volumes.every((v:any)=>/^[a-f0-9-]{36}$/i.test(v.uuid))||!volumes.some((v:any)=>v.roles.includes('System'))||!volumes.some((v:any)=>v.roles.includes('Data')))throw denied();
 await t.assertLive();return{guestUuid:t.guestUuid.toLowerCase(),diskBytes,containerUuid:String(c.APFSContainerUUID).toUpperCase(),mainContainerBytes:c.CapacityCeiling,volumes};
}
async function mutation(t:OriginalGuestDiskTransport,command:string,input?:string,issued?:()=>void){
 await t.assertLive();const output=await new Promise<string>((resolve,reject)=>{const child=spawn('/usr/bin/ssh',[...customerGuestSshOptions(t.options),'-o','ServerAliveInterval=10','-o','ServerAliveCountMax=3',destination(t),command],{stdio:['pipe','pipe','pipe']});let out='',bytes=0,marked=false;
  child.stdout.on('data',b=>{bytes+=b.length;if(out.length<65536)out+=b.toString();if(!marked&&out.includes('aglit-original-disk-shutdown-issued')){marked=true;issued?.()}});child.stderr.resume();child.once('error',()=>reject(denied()));child.once('close',(code,signal)=>code===0&&!signal&&bytes<=65536?resolve(out):reject(denied()));child.stdin.on('error',()=>{});child.stdin.end(input);
 });await t.assertLive();return output;
}
const resizeScript=`set -eu
umask 077
operation="$1"
expected="$2"
target="$3"
case "$operation" in *[!a-f0-9-]*|'') exit 64;; esac
base=/var/db/aglit-vm-disk-growth
if [ ! -e "$base" ]; then /bin/mkdir -m 700 "$base"; fi
[ -d "$base" ] && [ ! -L "$base" ] && [ "$(/usr/bin/stat -f '%u:%Lp' "$base")" = '0:700' ] || exit 65
dir="$base/$operation"
scope="$expected:$target"
if /bin/mkdir -m 700 "$dir" 2>/dev/null; then
  printf '%s' "$scope" > "$dir/input"
else
  [ -d "$dir" ] && [ ! -L "$dir" ] && [ "$(/usr/bin/stat -f '%u:%Lp' "$dir")" = '0:700' ] && [ "$(/bin/cat "$dir/input")" = "$scope" ] || exit 65
  if [ -f "$dir/result" ]; then
    code=$(/bin/cat "$dir/result")
    case "$code" in *[!0-9]*|'') exit 65;; esac
    printf '{"state":"done","exitCode":%s}' "$code"
  else
    printf '{"state":"uncertain"}'
  fi
  exit 0
fi
reference=$(/usr/sbin/diskutil info -plist / | /usr/bin/plutil -extract APFSContainerReference raw -o - -)
suffix=\${reference#disk}
case "$suffix" in *[!0-9]*|'') exit 65;; esac
actual=$(/usr/sbin/diskutil apfs list -plist "$reference" | /usr/bin/plutil -extract Containers.0.APFSContainerUUID raw -o - -)
[ "$actual" = "$expected" ] || exit 65
printf 'started' > "$dir/state"
/bin/sync
# The durable started record prevents replay after an SSH loss. Ignore HUP so
# losing the transport cannot interrupt Apple's filesystem operation.
trap '' HUP
set +e
/usr/sbin/diskutil apfs resizeContainer "$reference" 0 > "$dir/native.log" 2>&1
code=$?
set -e
printf '%s' "$code" > "$dir/result.next"
/bin/mv "$dir/result.next" "$dir/result"
/bin/sync
printf '{"state":"done","exitCode":%s}' "$code"
`;
export async function resizeOriginalGuestFilesystem(t:OriginalGuestDiskTransport,operationId:string,containerUuid:string,targetBytes:number){
 if(!/^[a-f0-9-]{36}$/.test(operationId)||!/^[a-f0-9-]{36}$/i.test(containerUuid)||!Number.isInteger(targetBytes/1000**3)||targetBytes<64*1000**3||targetBytes>1024*1000**3)throw denied();
 const command=['/usr/bin/sudo','-n','/bin/sh','-s','--',operationId,containerUuid.toUpperCase(),String(targetBytes)].map(shellQuote).join(' ');const out=await mutation(t,command,resizeScript);let result:any;try{result=JSON.parse(out)}catch{throw denied()}if(result.state!=='done'||result.exitCode!==0)throw denied();
}
export async function assertOriginalGuestDiskAdmin(t:OriginalGuestDiskTransport){await t.assertLive();try{await execute('/usr/bin/ssh',[...customerGuestSshOptions(t.options),destination(t),'/usr/bin/sudo -n /usr/bin/true'],{timeout:15000,maxBuffer:4096})}catch{throw denied()}await t.assertLive()}
export async function shutdownOriginalGuestForResize(t:OriginalGuestDiskTransport,issued:()=>void){await mutation(t,"/usr/bin/sudo -n /bin/sh -c 'printf \"aglit-original-disk-shutdown-issued\\n\"; /sbin/shutdown -h now'",undefined,issued)}
