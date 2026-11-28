import { spawn } from 'node:child_process';
import { guestProgram, guestPrelude, guestEnd } from './customer-guest-configuration';
import { parseCustomerNativeValidation } from '../../host-setup-shared/src/contracts/customer-local-setup-contract';
import type { CustomerLocalNativeValidation } from '../../host-setup-shared/src/contracts/customer-local-setup-contract';

/** Native-held pinned SSH transport. The SDK token is read and used only inside
 * the enrolled guest; no renderer input can select a session, target or command. */
export async function requestCustomerGuestNativeValidation(deps: {
  sshArgs: readonly string[]; destination: string; installationId: string;
  signal: AbortSignal; assertLive(): Promise<void>;
}, action: 'start' | 'status'): Promise<CustomerLocalNativeValidation> {
  if (!['start', 'status'].includes(action)) throw new Error('Invalid native setup action');
  await deps.assertLive();
  if (deps.signal.aborted) throw new Error('Mini computer setup cancelled');
  const source = guestPrelude + `
if(Object.keys(data).join(',')!=='action'||!['start','status'].includes(data.action))throw Error();
const file=path.join(root,'ipc/sdk-ipc.json');
const fd=fs.openSync(file,fs.constants.O_RDONLY|fs.constants.O_NOFOLLOW);let cfg;
try{const st=fs.fstatSync(fd);if(!st.isFile()||st.nlink!==1||st.uid!==process.getuid()||(st.mode&63)||st.size<1||st.size>16384)throw Error();cfg=JSON.parse(fs.readFileSync(fd,'utf8'))}finally{fs.closeSync(fd)}
if(typeof cfg.token!=='string'||!cfg.token)throw Error();
const res=await fetch('http://127.0.0.1:49117/customer-guest/session-authority',{
method:'POST',headers:{'content-type':'application/json','x-aglit-sdk-authorization':cfg.token},
body:JSON.stringify(data),signal:AbortSignal.timeout(15000)});
if(!res.ok)throw Error();const output=await res.text();if(Buffer.byteLength(output)>8192)throw Error();
process.stdout.write(output);` + guestEnd;
  const output = await new Promise<string>((resolve, reject) => {
    let bytes = 0, text = '', settled = false;
    const child = spawn('/usr/bin/ssh', [...deps.sshArgs, deps.destination, guestProgram(source)],
      { stdio: ['pipe', 'pipe', 'ignore'], signal: deps.signal });
    const finish = (error?: Error) => {
      if (settled) return;
      settled = true; clearTimeout(timer);
      if (error) { child.kill(); reject(error); } else resolve(text);
    };
    const timer = setTimeout(() => finish(new Error('Native setup check timed out')), 20000);
    child.stdout!.on('data', (chunk: Buffer) => {
      bytes += chunk.length;
      if (bytes > 8192) return finish(new Error('Native setup result exceeded its limit'));
      text += chunk.toString('utf8');
    });
    child.once('error', () => finish(new Error('Native setup connection unavailable')));
    child.once('close', code => finish(code === 0 ? undefined : new Error('Native setup check could not finish')));
    child.stdin!.on('error', () => finish(new Error('Native setup connection closed')));
    child.stdin!.end(JSON.stringify({ action }));
  });
  await deps.assertLive();
  if (deps.signal.aborted) throw new Error('Mini computer setup cancelled');
  return parseCustomerNativeValidation(JSON.parse(output), deps.installationId);
}
