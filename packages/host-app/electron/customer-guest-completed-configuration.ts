import { spawn } from 'node:child_process';
import type { NativeCustomerGuestEnrollment } from '../../desktop-app/electron/customer-mac-guest-authority';
import { guestProgram, guestPrelude, guestEnd } from './customer-guest-configuration';

/** Read-only migration of a completed guest, never an authorization or configure request. */
export const customerGuestCompletedConfigurationProgram = guestPrelude + String.raw`
const cp=require('child_process'),{DatabaseSync}=require('node:sqlite');
const uid=process.getuid(),same=(a,b)=>JSON.stringify(a)===JSON.stringify(b);
const emit=employeeId=>process.stdout.write(JSON.stringify({employeeId}));
const keys='enrollmentRevision,hostBinding,installationId,vmId';
if(Object.keys(data).sort().join(',')!==keys||!uid||!/^VirtualMac[0-9,]+$/.test(cp.execFileSync('/usr/sbin/sysctl',['-n','hw.model'],{encoding:'utf8',timeout:5000,maxBuffer:256}).trim()))throw Error();
const stamp=s=>[s.dev,s.ino,s.size,s.mtimeMs,s.ctimeMs,s.uid,s.mode,s.nlink].join(':');
const identity=s=>[s.dev,s.ino,s.uid,s.mode,s.nlink].join(':');
const prove=(file,privateMode=true)=>{const s=fs.lstatSync(file);if(!s.isFile()||s.isSymbolicLink()||s.nlink!==1||s.uid!==uid||(privateMode?(s.mode&511)!==384:Boolean(s.mode&18))||fs.realpathSync(file)!==file)throw Error();return s};
const read=(file,max)=>{const before=prove(file),fd=fs.openSync(file,fs.constants.O_RDONLY|fs.constants.O_NOFOLLOW);try{const st=fs.fstatSync(fd);if(stamp(st)!==stamp(before)||st.size<1||st.size>max)throw Error();const b=fs.readFileSync(fd);if(stamp(fs.fstatSync(fd))!==stamp(st)||stamp(prove(file))!==stamp(st)){b.fill(0);throw Error()}return b}finally{fs.closeSync(fd)}};
const json=file=>{const b=read(file,16384);try{return JSON.parse(b.toString('utf8'))}finally{b.fill(0)}};
const ownerFile=path.join(root,'native-local-owner.json');try{fs.lstatSync(ownerFile)}catch(e){if(e.code!=='ENOENT')throw e;emit(null);return}
for(const dir of [path.dirname(root),root]){const s=fs.lstatSync(dir);if(!s.isDirectory()||s.isSymbolicLink()||s.uid!==uid||(s.mode&63)||fs.realpathSync(dir)!==dir)throw Error()}
const owner=json(ownerFile);
if(!owner||Object.keys(owner).sort().join(',')!=='enrollmentRevision,guestUid,hostBinding,installationId,kind,vmId'||owner.kind!=='customer-local-guest-owner-v1'||owner.guestUid!==uid||Object.keys(data).some(k=>data[k]!==owner[k]))throw Error();
const file=path.join(root,'storage-v2.sqlite');let before;try{before=prove(file,false)}catch(e){if(e.code!=='ENOENT')throw e;emit(null);return}
const fd=fs.openSync(file,fs.constants.O_RDONLY|fs.constants.O_NOFOLLOW),sidecars=[];let db;
try{
if(identity(fs.fstatSync(fd))!==identity(before))throw Error();
for(const suffix of ['-wal','-shm']){const leaf=file+suffix;try{const st=prove(leaf,false),held=fs.openSync(leaf,fs.constants.O_RDONLY|fs.constants.O_NOFOLLOW);sidecars.push({file:leaf,fd:held,st});if(identity(fs.fstatSync(held))!==identity(st))throw Error()}catch(e){if(e.code!=='ENOENT')throw e}}
db=new DatabaseSync(file,{readOnly:true});db.exec('PRAGMA busy_timeout=1000; BEGIN');
const get=()=>db.prepare('SELECT CASE WHEN length(value)<=4096 THEN value ELSE NULL END AS value FROM storage_entries WHERE namespace=? AND key=? AND deleted=0').get('customer-local-guest-configuration-v1','agent');
const row=get();if(!row){if(!same(owner,json(ownerFile)))throw Error();emit(null);return}
if(typeof row.value!=='string'||Buffer.byteLength(row.value)>4096)throw Error();
const receipt=JSON.parse(row.value),uuid=/^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/;
if(!receipt||Object.keys(receipt).sort().join(',')!=='employeeId,guestUid,hostBinding,installationId,kind,version,vmId'||receipt.version!==1||receipt.kind!=='local-os'||receipt.guestUid!==uid||!uuid.test(receipt.employeeId)||['installationId','hostBinding','vmId'].some(k=>receipt[k]!==owner[k]))throw Error();
const sdkFile=path.join(root,'ipc/sdk-ipc.json'),sdk=json(sdkFile),origin=new URL(sdk.httpBaseUrl);
if(origin.protocol!=='http:'||origin.hostname!=='127.0.0.1'||origin.port!=='49117'||origin.username||origin.password||origin.pathname!=='/'||origin.search||origin.hash||typeof sdk.token!=='string'||!sdk.token)throw Error();
const response=await fetch(new URL('/agents/'+encodeURIComponent(receipt.employeeId),origin),{headers:{'x-aglit-sdk-authorization':sdk.token},signal:AbortSignal.timeout(6000),redirect:'error'});
if(response.status===404){emit('missing');return}if(response.status!==200)throw Error();
const reader=response.body?.getReader();if(!reader)throw Error();let bytes=Buffer.alloc(0);let agent;
try{while(true){const part=await reader.read();if(part.done)break;if(bytes.length+part.value.length>2097152){await reader.cancel();throw Error()}const next=Buffer.concat([bytes,part.value]);bytes.fill(0);bytes=next}agent=JSON.parse(bytes.toString('utf8'))}finally{bytes.fill(0);reader.releaseLock()}
if(agent?.agent?.id!==receipt.employeeId||!same(owner,json(ownerFile))||!same(sdk,json(sdkFile)))throw Error();
db.exec('COMMIT; BEGIN');if(get()?.value!==row.value)throw Error();
db.exec('COMMIT');if(identity(prove(file,false))!==identity(before))throw Error();for(const side of sidecars)if(identity(fs.fstatSync(side.fd))!==identity(side.st)||identity(prove(side.file,false))!==identity(side.st))throw Error();
emit(receipt.employeeId);
}finally{try{db?.close()}finally{fs.closeSync(fd);for(const side of sidecars)fs.closeSync(side.fd)}}
` + guestEnd;

/** Original native SSH only; SDK credentials stay in the guest. Every child is joined. */
export async function readCustomerGuestCompletedConfiguration(deps: {
  enrollment: Readonly<NativeCustomerGuestEnrollment>; sshArgs: readonly string[];
  destination: string; signal: AbortSignal; assertLive(): Promise<void>;
}): Promise<string | null> {
  await deps.assertLive();
  if (deps.signal.aborted || !/^[A-Za-z0-9][A-Za-z0-9._-]{0,63}@(10\.|192\.168\.)[0-9.]+$/.test(deps.destination))
    throw new Error('Guest model setup unavailable');
  // This is a read-only probe. Right after a runtime's first start its storage is
  // still being created and a small guest can be too busy to answer in time, so a
  // failed read is repeated a few times before setup reports it.
  const read = () => new Promise<string>((resolve, reject) => {
    const child = spawn('/usr/bin/ssh', ['-F', '/dev/null', ...deps.sshArgs, deps.destination, guestProgram(customerGuestCompletedConfigurationProgram)], { stdio: ['pipe', 'pipe', 'ignore'] });
    let output = '', failed = false, kill: ReturnType<typeof setTimeout> | undefined;
    const stop = () => { failed = true; child.kill('SIGTERM'); kill ??= setTimeout(() => child.kill('SIGKILL'), 2000); };
    const timer = setTimeout(stop, 20000);
    deps.signal.addEventListener('abort', stop, { once: true });
    child.on('error', stop); child.stdin.on('error', stop);
    child.stdout.on('data', bytes => { output += bytes; if (Buffer.byteLength(output) > 128) stop(); });
    child.once('close', code => { clearTimeout(timer); if (kill) clearTimeout(kill); deps.signal.removeEventListener('abort', stop);
      failed || code !== 0 || deps.signal.aborted ? reject(new Error('Guest model setup unavailable')) : resolve(output); });
    const owner = deps.enrollment.owner;
    child.stdin.end(JSON.stringify({ installationId: owner.installationId, hostBinding: owner.hostBinding, vmId: deps.enrollment.options.vmId, enrollmentRevision: deps.enrollment.revision }));
    if (deps.signal.aborted) stop();
  });
  let output = '';
  for (let attempt = 0; ; attempt++) {
    try { output = await read(); break; }
    catch (error) {
      if (attempt >= 5 || deps.signal.aborted) throw error;
      await new Promise<void>(resolve => { const timer = setTimeout(done, 5000); function done() { clearTimeout(timer); deps.signal.removeEventListener('abort', done); resolve(); } deps.signal.addEventListener('abort', done, { once: true }); });
      await deps.assertLive();
    }
  }
  await deps.assertLive();
  const value = JSON.parse(output);
  if (!value || Object.keys(value).join(',') !== 'employeeId' || value.employeeId !== null && value.employeeId !== 'missing' &&
      (typeof value.employeeId !== 'string' || !/^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/.test(value.employeeId)))
    throw new Error('Guest model setup unavailable');
  if (value.employeeId === 'missing') throw new Error('Original configured employee is unavailable; reconnect this mini computer.');
  return value.employeeId;
}
