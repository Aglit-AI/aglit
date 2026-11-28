import { spawn } from 'node:child_process';
import type { NativeCustomerGuestEnrollment } from '../../desktop-app/electron/customer-mac-guest-authority';
import { guestProgram } from './customer-guest-configuration';

function localOwnerProgram(stableRevision:boolean){return String.raw`
const fs=require('fs'),os=require('os'),path=require('path'),cp=require('child_process'),crypto=require('crypto');
let input='';process.stdin.on('data',b=>{input+=b;if(input.length>4096)process.exit(1)});
process.stdin.on('end',()=>{try{
const data=JSON.parse(input),uid=process.getuid();
if(!uid||!/^VirtualMac[0-9,]+$/.test(cp.execFileSync('/usr/sbin/sysctl',['-n','hw.model'],{encoding:'utf8',timeout:5000,maxBuffer:256}).trim()))throw Error();
if(Object.keys(data).sort().join(',')!=='enrollmentRevision,hostBinding,installationId,kind,vmId'||data.kind!=='customer-local-guest-owner-v1'||!/^customer-mac:[a-f0-9]{64}$/.test(data.hostBinding)||!/^aglit-[0-9a-f-]{36}$/.test(data.vmId)||![data.installationId,data.enrollmentRevision].every(x=>typeof x==='string'&&/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/.test(x)))throw Error();
const parent=path.join(os.homedir(),'Library/Application Support/Aglit Customer Guest'),root=path.join(parent,'profile');
for(const dir of [parent,root]){const st=fs.lstatSync(dir);if(!st.isDirectory()||st.isSymbolicLink()||st.uid!==uid||(st.mode&63)||fs.realpathSync(dir)!==dir)throw Error()}
const file=path.join(root,'native-local-owner.json');
try{const fd=fs.openSync(file,fs.constants.O_RDONLY|fs.constants.O_NOFOLLOW);try{const st=fs.fstatSync(fd);if(!st.isFile()||st.uid!==uid||st.nlink!==1||(st.mode&511)!==384||st.size>4096)throw Error();const previous=JSON.parse(fs.readFileSync(fd,'utf8'));if(Object.keys(previous).sort().join(',')!=='enrollmentRevision,guestUid,hostBinding,installationId,kind,vmId'||previous.kind!==data.kind||previous.installationId!==data.installationId||previous.hostBinding!==data.hostBinding||previous.vmId!==data.vmId||previous.guestUid!==uid||${stableRevision?'true':'false'}&&previous.enrollmentRevision!==data.enrollmentRevision)throw Error();if(previous.enrollmentRevision===data.enrollmentRevision){process.stdout.write('installed');return}}finally{fs.closeSync(fd)}}catch(e){if(e.code!=='ENOENT')throw e}
const temp=file+'.'+crypto.randomUUID();try{const fd=fs.openSync(temp,fs.constants.O_WRONLY|fs.constants.O_CREAT|fs.constants.O_EXCL|fs.constants.O_NOFOLLOW,384);try{fs.writeFileSync(fd,JSON.stringify({...data,guestUid:uid}));fs.fsyncSync(fd)}finally{fs.closeSync(fd)}fs.renameSync(temp,file);if(${stableRevision?'true':'false'}){const parent=fs.openSync(root,fs.constants.O_RDONLY|fs.constants.O_DIRECTORY|fs.constants.O_NOFOLLOW);try{fs.fsyncSync(parent)}finally{fs.closeSync(parent)}}}finally{try{fs.unlinkSync(temp)}catch(e){if(e.code!=='ENOENT')throw e}}
process.stdout.write('installed');
}catch{process.exitCode=1}});`;}
export const customerGuestLocalOwnerProgram=localOwnerProgram(false);
export const customerGuestStableLocalOwnerProgram=localOwnerProgram(true);

/** Main process only, after custody proved the exact enrolled VM and pinned SSH. */
export async function installCustomerGuestLocalOwner(deps: {
  enrollment: NativeCustomerGuestEnrollment; sshArgs: readonly string[];
  destination: string; signal: AbortSignal; assertLive(): Promise<void>;
}): Promise<void> {
  await deps.assertLive();
  if (deps.signal.aborted || !/^[A-Za-z0-9][A-Za-z0-9._-]{0,63}@(10\.|192\.168\.)[0-9.]+$/.test(deps.destination))
    throw new Error('Native guest enrollment unavailable');
  await new Promise<void>((resolve, reject) => {
    // Only the actual sandboxed MAS process opts into immutable revision
    // installation. This is source-held; no renderer/SSH input can select it.
    const stable=process.platform==='darwin'&&(process as NodeJS.Process&{readonly mas?:boolean}).mas===true;
    const child = spawn('/usr/bin/ssh', ['-F', '/dev/null', ...deps.sshArgs, deps.destination, guestProgram(stable?customerGuestStableLocalOwnerProgram:customerGuestLocalOwnerProgram)],
      { stdio: ['pipe', 'pipe', 'ignore'], signal: deps.signal });
    let output = ''; let failed = false;
    child.on('error', () => { failed = true; });
    child.stdin.on('error', () => { failed = true; });
    child.stdout.on('data', bytes => { output += bytes; if (output.length > 32) { failed = true; child.kill('SIGKILL'); } });
    child.once('close', code => {
      failed || deps.signal.aborted || code !== 0 || output !== 'installed'
        ? reject(new Error('Native guest enrollment unavailable')) : resolve();
    });
    const owner = deps.enrollment.owner;
    child.stdin.end(JSON.stringify({ kind: 'customer-local-guest-owner-v1',
      installationId: owner.installationId, hostBinding: owner.hostBinding,
      vmId: deps.enrollment.options.vmId, enrollmentRevision: deps.enrollment.revision }));
  });
  await deps.assertLive();
}
