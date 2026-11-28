import {networkInterfaces} from 'node:os';
import {spawn} from 'node:child_process';
import {parseHostPhoneBridge, type HostPhoneBridge} from '../../types/src/device-registration';
import type {NativeCustomerGuestEnrollment} from '../../desktop-app/electron/customer-mac-guest-authority';
import {guestPrelude, guestEnd, guestProgram} from './customer-guest-configuration';
import schema from '../../types/schema/host-phone-bridge.schema.json';
import {validateCustomerMacFactorySourceValue} from './customer-mac-factory-contract';

/** The enrolled VM address selects its original host-only interface. Never
 * accept transport configuration from a renderer, chat or registration request.
 */
export function customerGuestPhoneBridge(enrollment: Readonly<NativeCustomerGuestEnrollment>, destination: string): HostPhoneBridge {
  const address = /^[A-Za-z0-9._-]+@((?:10\.|192\.168\.)[0-9.]+)$/.exec(destination)?.[1];
  if (!address) throw Error('Original guest network required');
  const ipv4 = (text: string) => text.split('.').reduce((n, v) => (n << 8) | Number(v), 0);
  const gateways = [...new Set(Object.values(networkInterfaces()).flatMap(entries => entries ?? [])
    .filter(entry => entry.family === 'IPv4' && !entry.internal &&
      (ipv4(entry.address) & ipv4(entry.netmask)) === (ipv4(address) & ipv4(entry.netmask)))
    .map(entry => entry.address))];
  if (gateways.length !== 1) throw Error('Original guest host-only interface required');
  const gateway = gateways[0];
  const configured = process.env.AGLIT_HOST_IOS_DEVICE_BRIDGE_URL?.trim();
  const url = new URL(configured || `http://${gateway}:51873`);
  if (configured && ['127.0.0.1', 'localhost'].includes(url.hostname)) url.hostname = gateway;
  if (url.hostname !== gateway || url.pathname !== '/' || url.search || url.hash || url.username || url.password)
    throw Error('Phone bridge must belong to the original host-only interface');
  const record={kind:'aglit-host-phone-bridge-v1',installationId:enrollment.owner.installationId,
    hostBinding:enrollment.owner.hostBinding,vmId:enrollment.options.vmId,enrollmentRevision:enrollment.revision,
    bridgeUrl:url.origin,token:process.env.AGLIT_HOST_IOS_BRIDGE_TOKEN || ''};
  validateCustomerMacFactorySourceValue(record,schema);
  return parseHostPhoneBridge(record,
    {...enrollment.owner,vmId:enrollment.options.vmId,enrollmentRevision:enrollment.revision});
}

/** Fixed private receipt handoff through the original enrolled SSH transport.
 * Reconnect refreshes this file without changing the app, process or account.
 */
export async function provisionCustomerGuestPhoneBridge(deps: {
  enrollment: Readonly<NativeCustomerGuestEnrollment>; sshArgs: readonly string[]; destination: string;
  signal: AbortSignal; assertLive(): Promise<void>;
}): Promise<void> {
  await deps.assertLive(); deps.signal.throwIfAborted();
  const record = customerGuestPhoneBridge(deps.enrollment, deps.destination);
  const program = guestPrelude + `const parse=${parseHostPhoneBridge.toString()};` + String.raw`
const crypto=require('node:crypto'),uid=process.getuid();
if(!uid)throw Error();
const read=file=>{const s=fs.lstatSync(file),fd=fs.openSync(file,fs.constants.O_RDONLY|fs.constants.O_NOFOLLOW);try{
 if(!s.isFile()||s.isSymbolicLink()||s.uid!==uid||s.nlink!==1||(s.mode&511)!==384||s.size<1||s.size>8192||fs.realpathSync(file)!==file)throw Error();
 const same=v=>v.dev===s.dev&&v.ino===s.ino&&v.size===s.size&&v.mtimeMs===s.mtimeMs&&v.ctimeMs===s.ctimeMs;
 const bytes=fs.readFileSync(fd);if(!same(fs.fstatSync(fd))||!same(fs.lstatSync(file)))throw Error();return bytes;
}finally{fs.closeSync(fd)}};
for(const dir of [path.dirname(root),root]){const s=fs.lstatSync(dir);if(!s.isDirectory()||s.isSymbolicLink()||s.uid!==uid||(s.mode&63)||fs.realpathSync(dir)!==dir)throw Error()}
const ownerFile=path.join(root,'native-local-owner.json'),original=read(ownerFile),owner=JSON.parse(original);
if(owner.kind!=='customer-local-guest-owner-v1'||owner.guestUid!==uid)throw Error();
const record=parse(data,owner),file=path.join(root,'host-phone-bridge.json');
try{const previous=read(file);parse(JSON.parse(previous),owner);if(previous.equals(Buffer.from(JSON.stringify(record)))){process.stdout.write('provisioned');return}}catch(e){if(e.code!=='ENOENT')throw e}
const temp=file+'.'+crypto.randomUUID();try{const fd=fs.openSync(temp,fs.constants.O_WRONLY|fs.constants.O_CREAT|fs.constants.O_EXCL|fs.constants.O_NOFOLLOW,384);
try{fs.writeFileSync(fd,JSON.stringify(record));fs.fsyncSync(fd)}finally{fs.closeSync(fd)}
if(!read(ownerFile).equals(original))throw Error();fs.renameSync(temp,file);
const parent=fs.openSync(root,fs.constants.O_RDONLY|fs.constants.O_DIRECTORY|fs.constants.O_NOFOLLOW);try{fs.fsyncSync(parent)}finally{fs.closeSync(parent)}
}finally{try{fs.unlinkSync(temp)}catch(e){if(e.code!=='ENOENT')throw e}}
process.stdout.write('provisioned');
` + guestEnd;
  await new Promise<void>((resolve, reject) => {
    const child=spawn('/usr/bin/ssh',['-F','/dev/null',...deps.sshArgs,deps.destination,guestProgram(program)],{stdio:['pipe','pipe','ignore']});
    let output='',failed=false,kill:ReturnType<typeof setTimeout>|undefined;
    const stop=()=>{failed=true;child.kill('SIGTERM');kill??=setTimeout(()=>child.kill('SIGKILL'),2000)};
    const timer=setTimeout(stop,20000);deps.signal.addEventListener('abort',stop,{once:true});
    child.on('error',stop);child.stdin.on('error',stop);
    child.stdout.on('data',bytes=>{output+=bytes;if(output.length>32)stop()});
    child.once('close',code=>{clearTimeout(timer);clearTimeout(kill);deps.signal.removeEventListener('abort',stop);
      failed||code!==0||output!=='provisioned'?reject(Error('Original Host phone connection could not be provisioned')):resolve()});
    child.stdin.end(JSON.stringify(record));if(deps.signal.aborted)stop();
  });
  await deps.assertLive();
}
