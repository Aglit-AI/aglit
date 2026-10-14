import { spawn } from 'node:child_process';
import type { NativeCustomerGuestEnrollment } from './customer-mac-guest-authority';
import { configureCustomerGuest, guestProgram, guestPrelude, guestEnd } from './customer-guest-configuration';

const selectionProgram = String.raw`
const cp=require('child_process'),crypto=require('crypto');
if(Object.keys(data).sort().join(',')!==(data.browserAccountId?'accountId,browserAccountId,enrollmentRevision,hostBinding,installationId,model,provider,vmId':'accountId,enrollmentRevision,hostBinding,installationId,model,provider,vmId'))throw Error();
const stamp=s=>[s.dev,s.ino,s.size,s.mtimeMs,s.ctimeMs,s.uid,s.mode,s.nlink].join(':');
const privateRead=(file,maximum)=>{const home=fs.realpathSync(process.env.HOME);if(!file.startsWith(home+path.sep))throw Error();let parent=path.dirname(file);while(parent!==home){const st=fs.lstatSync(parent);if(!st.isDirectory()||st.isSymbolicLink()||st.uid!==process.getuid()||(st.mode&18)||fs.realpathSync(parent)!==parent)throw Error();parent=path.dirname(parent)}const leafParent=fs.lstatSync(path.dirname(file));if(leafParent.mode&63)throw Error();const fd=fs.openSync(file,fs.constants.O_RDONLY|fs.constants.O_NOFOLLOW);try{const s=fs.fstatSync(fd);if(!s.isFile()||s.uid!==process.getuid()||s.nlink!==1||(s.mode&511)!==384||s.size<1||s.size>maximum||fs.realpathSync(file)!==file)throw Error();const b=fs.readFileSync(fd);const n=fs.fstatSync(fd),p=fs.lstatSync(file);if(stamp(s)!==stamp(n)||stamp(s)!==stamp(p)){b.fill(0);throw Error()}return b}finally{fs.closeSync(fd)}};
const readJson=(file)=>{const b=privateRead(file,4096);try{return JSON.parse(b.toString('utf8'))}finally{b.fill(0)}};
const rs=fs.lstatSync(root),parent=fs.lstatSync(path.dirname(root));if(!rs.isDirectory()||rs.isSymbolicLink()||rs.uid!==process.getuid()||(rs.mode&63)||fs.realpathSync(root)!==root||!parent.isDirectory()||parent.isSymbolicLink()||parent.uid!==process.getuid()||(parent.mode&63))throw Error();
const owner=readJson(path.join(root,'native-local-owner.json'));
if(owner.kind!=='customer-local-guest-owner-v1'||Object.keys(owner).sort().join(',')!=='enrollmentRevision,guestUid,hostBinding,installationId,kind,vmId'||owner.guestUid!==process.getuid()||!/^VirtualMac[0-9,]+$/.test(cp.execFileSync('/usr/sbin/sysctl',['-n','hw.model'],{encoding:'utf8',timeout:5000,maxBuffer:256}).trim())||['installationId','hostBinding','vmId','enrollmentRevision'].some(k=>owner[k]!==data[k]))throw Error();
const uuid=x=>typeof x==='string'&&/^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/.test(x);
if(!['codex','grok','gemini','claude'].includes(data.provider)||!uuid(data.accountId)||(data.browserAccountId&&!uuid(data.browserAccountId))||typeof data.model!=='string'||!data.model||data.model.length>100)throw Error();
const bundle=path.join(path.dirname(root),'Aglit AI.app');cp.execFileSync('/usr/bin/codesign',['--verify','--deep','--strict','-R','=identifier "ai.aglit.desktop" and anchor apple generic and certificate leaf[subject.OU] = "8DVJD3J343"',bundle],{stdio:'ignore',timeout:30000});
const admission=path.join(bundle,'Contents/Resources/app.asar.unpacked/dist-electron/desktop-app/electron/customer-mac-model-admission.js');
const code=fs.lstatSync(admission);if(!code.isFile()||code.isSymbolicLink()||fs.realpathSync(admission)!==admission)throw Error();
require(admission).parseCustomerMacModelSelection({kind:'customer-mac-model-selection-v1',...data,guestUid:owner.guestUid},owner);
for(const [provider,accountId]of [[data.provider,data.accountId],...(data.browserAccountId?[['codex',data.browserAccountId]]:[])]){
const receipt=readJson(path.join(root,'provider-account-copies',provider+'.json'));
if(Object.keys(receipt).sort().join(',')!=='accountId,hostBinding,installationId,provider,sha,state,version,vmId'||receipt.version!==1||receipt.state!=='ready'||receipt.provider!==provider||receipt.accountId!==accountId||['installationId','hostBinding','vmId'].some(k=>receipt[k]!==owner[k]))throw Error();
const auth=path.join(process.env.HOME,'.'+provider,provider==='claude'?'.credentials.json':provider==='gemini'?'oauth_creds.json':'auth.json'),b=privateRead(auth,1048576);
try{if(crypto.createHash('sha256').update(b).digest('hex')!==receipt.sha)throw Error();
if(provider==='claude'){const dir=path.join(root,'claude');try{fs.mkdirSync(dir,{mode:448})}catch(e){if(e.code!=='EEXIST')throw e}const st=fs.lstatSync(dir);if(!st.isDirectory()||st.isSymbolicLink()||st.uid!==owner.guestUid||(st.mode&63)||fs.realpathSync(dir)!==dir)throw Error();const target=path.join(dir,'.credentials.json');try{const old=privateRead(target,1048576);try{if(!old.equals(b))throw Error()}finally{old.fill(0)}}catch(e){if(e.code!=='ENOENT')throw e;fs.writeFileSync(target,b,{flag:'wx',mode:384})}}
}finally{b.fill(0)}}
const value={kind:'customer-mac-model-selection-v1',...data,guestUid:owner.guestUid};const file=path.join(root,'mac-model-selection.json');
try{const old=readJson(file);if(old.kind!==value.kind||['installationId','hostBinding','vmId','guestUid'].some(k=>old[k]!==value[k]))throw Error()}catch(e){if(e.code!=='ENOENT')throw e}
const temp=file+'.'+crypto.randomUUID();try{fs.writeFileSync(temp,JSON.stringify(value),{flag:'wx',mode:384});fs.renameSync(temp,file)}finally{try{fs.unlinkSync(temp)}catch(e){if(e.code!=='ENOENT')throw e}}
const plist=path.join(path.dirname(root),'runtime.plist'),label='ai.aglit.customer-guest.'+owner.vmId;
if(cp.execFileSync('/usr/libexec/PlistBuddy',['-c','Print :Label',plist],{encoding:'utf8',timeout:5000,maxBuffer:256}).trim()!==label)throw Error();
cp.execFileSync('/bin/launchctl',['kickstart','-k','gui/'+owner.guestUid+'/'+label],{stdio:'ignore',timeout:15000});
if(JSON.stringify(readJson(file))!==JSON.stringify(value))throw Error();
let ready=false;for(let i=0;i<10;i++){
if(JSON.stringify(readJson(path.join(root,'native-local-owner.json')))!==JSON.stringify(owner)||JSON.stringify(readJson(file))!==JSON.stringify(value))throw Error();
try{const connection=readJson(path.join(root,'customer-model-transport.json'));if(Object.keys(connection).sort().join(',')!=='baseUrl,connectionId,purpose,token,version'||connection.version!==2||connection.baseUrl!=='http://127.0.0.1:49281'||typeof connection.token!=='string'||!/^[a-f0-9]{64}$/.test(connection.token)||!uuid(connection.connectionId))throw Error();
const result=await fetch(connection.baseUrl+'/health',{headers:{authorization:'Bearer '+connection.token},signal:AbortSignal.timeout(1000),redirect:'error'});if(result.ok){const h=await result.json();if(Object.keys(h).sort().join(',')!=='accountId,connectionId,enrollmentRevision,installationId,kind,model,provider,vmId'||h.kind!=='customer-mac-guest-model-service-v1'||h.connectionId!==connection.connectionId||['installationId','vmId','enrollmentRevision','provider','accountId','model'].some(k=>h[k]!==value[k]))throw Error();ready=true;break}}
catch{}await new Promise(r=>setTimeout(r,1000))}
if(!ready||JSON.stringify(readJson(file))!==JSON.stringify(value))throw Error();process.stdout.write('selected');`;

/** Native composition only: selection/credentials already belong to the original VM.
 * The host launches no provider/browser inference process and exposes no proxy. */
export async function startCustomerGuestModelSelection(deps: {
  enrollment: NativeCustomerGuestEnrollment; sshArgs: readonly string[]; destination: string; signal: AbortSignal;
  assertLive(): Promise<void>; assertOwner(): Promise<unknown>; provider: 'codex' | 'grok' | 'gemini' | 'claude';
  selectedAccountId: string; browserAccountId?: string; employeeName: string; systemPrompt: string; model: string;
}) {
  await deps.assertLive(); await deps.assertOwner();
  if (!/^[A-Za-z0-9][A-Za-z0-9._-]{0,63}@(10\.|192\.168\.)[0-9.]+$/.test(deps.destination)) throw new Error('Original private guest transport required');
  const lifetime = new AbortController(); let closed = false;
  const children = new Set<ReturnType<typeof spawn>>();
  const abort = () => lifetime.abort(); deps.signal.addEventListener('abort', abort, { once: true }); if (deps.signal.aborted) abort();
  const rpc = async (source: string, data: object): Promise<string> => {
    await deps.assertLive(); await deps.assertOwner();
    if (closed || lifetime.signal.aborted) throw new Error('Guest model setup revoked');
    return new Promise((resolve, reject) => {
      const child = spawn('/usr/bin/ssh', [...deps.sshArgs, deps.destination, guestProgram(source)], { stdio: ['pipe', 'pipe', 'ignore'] });
      children.add(child); let output = '', failed = false, kill: ReturnType<typeof setTimeout> | undefined;
      const stop = () => { failed = true; child.kill('SIGTERM'); kill ??= setTimeout(() => child.kill('SIGKILL'), 2000); };
      const timeout = setTimeout(stop, 90000); lifetime.signal.addEventListener('abort', stop, { once: true }); if (lifetime.signal.aborted) stop();
      child.on('error', stop); child.stdin.on('error', stop); child.stdout.on('data', b => { output += b; if (output.length > 4096) stop(); });
      child.once('close', code => { clearTimeout(timeout); if (kill) clearTimeout(kill); lifetime.signal.removeEventListener('abort', stop); children.delete(child);
        failed || code !== 0 || lifetime.signal.aborted ? reject(new Error('Guest model setup unavailable')) : resolve(output); });
      child.stdin.end(JSON.stringify(data));
    });
  };
  let closing: Promise<void> | undefined;
  const close = () => closing ??= (async () => {
    closed = true; lifetime.abort(); deps.signal.removeEventListener('abort', abort);
    await Promise.all([...children].map(child => new Promise<void>((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error('Original guest setup child did not settle')), 10000);
      child.once('close', () => { clearTimeout(timer); resolve(); });
    })));
  })();
  lifetime.signal.addEventListener('abort', () => { void close().catch(() => undefined); }, { once: true });
  const owner = deps.enrollment.owner;
  const configuration = (async () => {
    const response = await rpc(guestPrelude + selectionProgram + guestEnd, {
      installationId: owner.installationId, hostBinding: owner.hostBinding, vmId: deps.enrollment.options.vmId,
      enrollmentRevision: deps.enrollment.revision, provider: deps.provider, accountId: deps.selectedAccountId,
      model: deps.model, ...(deps.browserAccountId ? { browserAccountId: deps.browserAccountId } : {}),
    });
    if (response !== 'selected') throw new Error('Guest model selection unavailable');
    return configureCustomerGuest({ ...deps, rpc, ownerId: owner.installationId, localInstallationId: owner.installationId,
      signal: lifetime.signal, isClosed: () => closed });
  })();
  void configuration.catch(() => close().catch(() => undefined));
  return { close, configuration };
}
