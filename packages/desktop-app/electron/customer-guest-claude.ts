import { startCustomerGuestBrowserTransport, type CustomerGuestModelTransportDependencies } from './customer-guest-model-transport';
import { spawn } from 'node:child_process';
import { configureCustomerGuest, guestProgram, guestPrelude, guestEnd } from './customer-guest-configuration';

/** Native enrolled-guest path. Claude Code owns inference inside the VM. */
export async function startCustomerGuestClaude(deps: {
  sshArgs: readonly string[]; destination: string; enrollmentVMId: string; signal: AbortSignal;
  assertLive: () => Promise<void>; assertOwner: () => Promise<unknown>;
  ownerId: string; ownerEmail?: string; localInstallationId?: string; employeeName: string; systemPrompt: string;
  selectedAccountId: string; model: string; credential: () => Buffer;
  /** Explicit native-approved Codex account; no inference-provider substitution. */
  browserSelectedAccountId?: string; accounts?: CustomerGuestModelTransportDependencies['accounts'];
}) {
  if (!/^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/.test(deps.enrollmentVMId) ||
      !/^[A-Za-z0-9][A-Za-z0-9._-]{0,63}@(10\.|192\.168\.)[0-9.]+$/.test(deps.destination) ||
      !/^[0-9a-f-]{36}$/.test(deps.selectedAccountId)) throw new Error('Claude guest setup unavailable');
  await deps.assertLive(); await deps.assertOwner();
  const lifetime = new AbortController();
  const abort = () => lifetime.abort();
  deps.signal.addEventListener('abort', abort, { once: true });
  if (deps.signal.aborted) abort();
  let closed = false;
  let browser: Awaited<ReturnType<typeof startCustomerGuestBrowserTransport>> | undefined;
  const children = new Set<ReturnType<typeof spawn>>();
  const rpc = async (source: string, data: object): Promise<string> => {
    await deps.assertLive(); await deps.assertOwner();
    if (closed || lifetime.signal.aborted) throw new Error('Claude setup revoked');
    return new Promise((resolve, reject) => {
      const child = spawn('/usr/bin/ssh', [...deps.sshArgs, deps.destination, guestProgram(source)], {
        stdio: ['pipe', 'pipe', 'ignore'], signal: lifetime.signal,
      });
      children.add(child);
      const output: Buffer[] = []; let size = 0; let failed = false;
      const timer = setTimeout(() => { failed = true; child.kill('SIGKILL'); }, 12000);
      child.stdout.on('data', bytes => {
        size += bytes.length;
        if (size > 4096) { failed = true; child.kill('SIGKILL'); } else output.push(bytes);
      });
      child.on('error', () => { failed = true; });
      child.stdin.on('error', () => { failed = true; });
      child.once('close', code => {
        clearTimeout(timer); children.delete(child);
        if (failed || code !== 0 || lifetime.signal.aborted) reject(new Error('Claude guest setup unavailable'));
        else resolve(Buffer.concat(output).toString('utf8'));
      });
      child.stdin.end(JSON.stringify(data));
    });
  };
  const close = async () => {
    if (closed) return;
    closed = true; lifetime.abort(); await browser?.close(); deps.signal.removeEventListener('abort', abort);
    await Promise.all([...children].map(child => new Promise<void>(resolve => {
      const timer = setTimeout(() => child.kill('SIGKILL'), 2000);
      child.once('close', () => { clearTimeout(timer); resolve(); }); child.kill('SIGTERM');
    })));
  };
  lifetime.signal.addEventListener('abort', () => { void close(); }, { once: true });
  if (deps.browserSelectedAccountId) {
    if (!deps.accounts || !deps.localInstallationId) { await close(); throw new Error('Native-approved Codex browser account required'); }
    try { browser = await startCustomerGuestBrowserTransport({ ...deps, signal: lifetime.signal, accounts: deps.accounts, browserSelectedAccountId: deps.browserSelectedAccountId }); }
    catch { await close(); throw new Error('Claude browser authority unavailable'); }
    if (closed || lifetime.signal.aborted) { await browser.close(); throw new Error('Claude setup revoked'); }
  }
  // Credentials follow the private SDK's actual account or native enrollment proof.
  const configuration = configureCustomerGuest({ ...deps, rpc, signal: lifetime.signal,
    isClosed: () => closed, provider: 'claude', beforeConfigure: async () => {
      await deps.assertOwner(); await deps.assertLive();
      const credential = deps.credential();
      try {
        if (!credential.length || credential.length > 65536) throw new Error('Claude credential unavailable');
        await rpc(guestPrelude + `
const crypto=require('crypto');
const privateEntry=(file,directory)=>{const st=fs.lstatSync(file);if(st.isSymbolicLink()||st.uid!==process.getuid()||(st.mode&63)||(directory?!st.isDirectory():!st.isFile()||st.nlink!==1))throw Error();};
privateEntry(root,true);if(fs.realpathSync(root)!==root)throw Error();const dir=path.join(root,'claude');try{fs.mkdirSync(dir,{mode:448})}catch(e){if(e.code!=='EEXIST')throw e}privateEntry(dir,true);
const file=path.join(dir,'.credentials.json'),receipt=path.join(dir,'.aglit-customer-account.json');
let saved;try{privateEntry(receipt,false);const fd=fs.openSync(receipt,fs.constants.O_RDONLY|fs.constants.O_NOFOLLOW);try{if(fs.fstatSync(fd).size>16384)throw Error();saved=JSON.parse(fs.readFileSync(fd,'utf8'))}finally{fs.closeSync(fd)}}catch(e){if(e.code!=='ENOENT')throw e}
if(saved&&(saved.ownerId!==data.ownerId||saved.accountId!==data.accountId||saved.provider!=='claude'||saved.vmId!==data.vmId))throw Error();
if(!saved&&fs.existsSync(file))throw Error();
const bytes=Buffer.from(data.credential,'base64');
try{
const auth=JSON.parse(bytes.toString('utf8'));if(!auth.claudeAiOauth?.accessToken||!auth.claudeAiOauth?.refreshToken||bytes.length>65536)throw Error();
const sha=crypto.createHash('sha256').update(bytes).digest('hex');
if(!saved){saved={version:1,provider:'claude',ownerId:data.ownerId,accountId:data.accountId,vmId:data.vmId,state:'seeding',sha};fs.writeFileSync(receipt,JSON.stringify(saved),{mode:384,flag:'wx'})}
if(saved.version!==1||!['seeding','ready'].includes(saved.state))throw Error();
if(saved.state==='seeding'){
if(saved.sha!==sha)throw Error();
try{fs.writeFileSync(file,bytes,{mode:384,flag:'wx'})}catch(e){if(e.code!=='EEXIST')throw e;privateEntry(file,false);const fd=fs.openSync(file,fs.constants.O_RDONLY|fs.constants.O_NOFOLLOW);let old;try{if(fs.fstatSync(fd).size>65536)throw Error();old=fs.readFileSync(fd);if(crypto.createHash('sha256').update(old).digest('hex')!==sha)throw Error()}finally{old?.fill(0);fs.closeSync(fd)}}
const temp=receipt+'.'+crypto.randomUUID();try{fs.writeFileSync(temp,JSON.stringify({...saved,state:'ready'}),{mode:384,flag:'wx'});fs.renameSync(temp,receipt)}finally{try{fs.unlinkSync(temp)}catch(e){if(e.code!=='ENOENT')throw e}}
}
privateEntry(file,false);
}finally{bytes.fill(0)}
` + guestEnd, { ownerId: deps.ownerId, accountId: deps.selectedAccountId,
          vmId: deps.enrollmentVMId, credential: credential.toString('base64') });
      } finally { credential.fill(0); }
    } });
  void configuration.catch(() => close().catch(() => undefined));
  return { close, configuration };
}
