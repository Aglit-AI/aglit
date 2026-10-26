import { spawn } from 'node:child_process';
import type { NativeCustomerGuestEnrollment } from './customer-mac-guest-authority';
import { configureCustomerGuest, customerGuestConfigurationFailure, type CustomerGuestConfigurationFailure, guestProgram, guestPrelude, guestEnd } from './customer-guest-configuration';
import {customerGuestAccountRotationIntentMaxBytes,parseCustomerGuestAccountRotationIntent} from '../../host-setup-shared/src/contracts/customer-guest-account-rotation-intent.cjs';

const selectionProgram = String.raw`
const cp=require('child_process'),crypto=require('crypto');
if(Object.keys(data).sort().join(',')!==(data.browserAccountId?'accountId,browserAccountId,enrollmentRevision,hostBinding,installationId,model,provider,vmId':'accountId,enrollmentRevision,hostBinding,installationId,model,provider,vmId'))throw Error();
const stamp=s=>[s.dev,s.ino,s.size,s.mtimeMs,s.ctimeMs,s.uid,s.mode,s.nlink].join(':');
const privateRead=(file,maximum)=>{const home=fs.realpathSync(process.env.HOME);if(!file.startsWith(home+path.sep))throw Error();let parent=path.dirname(file);while(parent!==home){const st=fs.lstatSync(parent);if(!st.isDirectory()||st.isSymbolicLink()||st.uid!==process.getuid()||(st.mode&18)||fs.realpathSync(parent)!==parent)throw Error();parent=path.dirname(parent)}const leafParent=fs.lstatSync(path.dirname(file));if(leafParent.mode&63)throw Error();const fd=fs.openSync(file,fs.constants.O_RDONLY|fs.constants.O_NOFOLLOW);try{const s=fs.fstatSync(fd);if(!s.isFile()||s.uid!==process.getuid()||s.nlink!==1||(s.mode&511)!==384||s.size<1||s.size>maximum||fs.realpathSync(file)!==file)throw Error();const b=fs.readFileSync(fd);const n=fs.fstatSync(fd),p=fs.lstatSync(file);if(stamp(s)!==stamp(n)||stamp(s)!==stamp(p)){b.fill(0);throw Error()}return b}finally{fs.closeSync(fd)}};
const readJson=(file)=>{const b=privateRead(file,4096);try{return JSON.parse(b.toString('utf8'))}finally{b.fill(0)}};
const rs=fs.lstatSync(root),parent=fs.lstatSync(path.dirname(root));if(!rs.isDirectory()||rs.isSymbolicLink()||rs.uid!==process.getuid()||(rs.mode&63)||fs.realpathSync(root)!==root||!parent.isDirectory()||parent.isSymbolicLink()||parent.uid!==process.getuid()||(parent.mode&63))throw Error();
modelPhase='owner';const owner=readJson(path.join(root,'native-local-owner.json'));
if(owner.kind!=='customer-local-guest-owner-v1'||Object.keys(owner).sort().join(',')!=='enrollmentRevision,guestUid,hostBinding,installationId,kind,vmId'||owner.guestUid!==process.getuid()||!/^VirtualMac[0-9,]+$/.test(cp.execFileSync('/usr/sbin/sysctl',['-n','hw.model'],{encoding:'utf8',timeout:5000,maxBuffer:256}).trim())||['installationId','hostBinding','vmId','enrollmentRevision'].some(k=>owner[k]!==data[k]))throw Error();
const uuid=x=>typeof x==='string'&&/^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/.test(x);
if(!['codex','grok','gemini','claude','muse','antigravity'].includes(data.provider)||!uuid(data.accountId)||(data.browserAccountId&&!uuid(data.browserAccountId))||typeof data.model!=='string'||!/^[A-Za-z0-9][A-Za-z0-9._:/-]{0,127}$/.test(data.model))throw Error();
modelPhase='publisher';const bundle=path.join(path.dirname(root),'Aglit AI.app');cp.execFileSync('/usr/bin/codesign',['--verify','--deep','--strict','-R','=identifier "ai.aglit.desktop" and anchor apple generic and certificate leaf[subject.OU] = "8DVJD3J343"',bundle],{stdio:'ignore',timeout:30000});
const admission=path.join(bundle,'Contents/Resources/app.asar.unpacked/dist-electron/desktop-app/electron/customer-mac-model-admission.js');
const code=fs.lstatSync(admission);if(!code.isFile()||code.isSymbolicLink()||fs.realpathSync(admission)!==admission)throw Error();
require(admission).parseCustomerMacModelSelection({kind:'customer-mac-model-selection-v1',...data,guestUid:owner.guestUid},owner);
const selectedAccounts=[[data.provider,data.accountId],...(data.browserAccountId?[['codex',data.browserAccountId]]:[])];
const requestedSelection={kind:'customer-mac-model-selection-v1',...data,guestUid:owner.guestUid},selectionFile=path.join(root,'mac-model-selection.json');
const waitForHealth=async(value,file)=>{modelPhase='health';let ready=false;for(let i=0;i<10;i++){
if(JSON.stringify(readJson(path.join(root,'native-local-owner.json')))!==JSON.stringify(owner)||JSON.stringify(readJson(file))!==JSON.stringify(value))throw Error();
try{const connection=readJson(path.join(root,'customer-model-transport.json'));if(Object.keys(connection).sort().join(',')!=='baseUrl,connectionId,purpose,token,version'||connection.version!==2||connection.baseUrl!=='http://127.0.0.1:49281'||typeof connection.token!=='string'||!/^[a-f0-9]{64}$/.test(connection.token)||!uuid(connection.connectionId))throw Error();
const result=await fetch(connection.baseUrl+'/health',{headers:{authorization:'Bearer '+connection.token},signal:AbortSignal.timeout(1000),redirect:'error'});if(result.ok){const h=await result.json();if(Object.keys(h).sort().join(',')!=='accountId,authMode,brokerReady,connectionId,enrollmentRevision,installationId,kind,model,nativeBrowser,ok,provider,vmId'||h.kind!=='customer-mac-guest-model-service-v1'||h.ok!==true||h.brokerReady!==true||h.authMode!=='customer-local-owner'||h.nativeBrowser!==Boolean(value.browserAccountId)||h.connectionId!==connection.connectionId||['installationId','vmId','enrollmentRevision','provider','accountId','model'].some(k=>h[k]!==value[k]))throw Error();ready=true;break}}
catch{}await new Promise(r=>setTimeout(r,1000))}if(!ready)throw Error();};
const accountReceipt=(provider,accountId)=>{
const receipt=readJson(path.join(root,'provider-account-copies',provider+'.json'));
if(Object.keys(receipt).sort().join(',')!=='accountId,hostBinding,installationId,provider,sha,state,version,vmId'||receipt.version!==1||receipt.state!=='ready'||receipt.provider!==provider||receipt.accountId!==accountId||['installationId','hostBinding','vmId'].some(k=>receipt[k]!==owner[k])||typeof receipt.sha!=='string'||!/^[a-f0-9]{64}$/.test(receipt.sha))throw Error();return receipt;};
modelPhase='account';for(const [provider,accountId]of selectedAccounts)accountReceipt(provider,accountId);
const parseRotationIntent=(${parseCustomerGuestAccountRotationIntent.toString()});let recoverPending=false;
for(const [provider,accountId]of selectedAccounts){if(!['codex','grok'].includes(provider))continue;
let bytes;try{bytes=privateRead(path.join(root,'provider-account-copies',provider+'.rotation.json'),${customerGuestAccountRotationIntentMaxBytes})}catch(e){if(e.code==='ENOENT')continue;throw e}
try{const intent=parseRotationIntent(JSON.parse(bytes.toString('utf8')),owner,provider,accountId),receipt=accountReceipt(provider,accountId);
const auth=privateRead(path.join(process.env.HOME,'.'+provider,'auth.json'),1048576);let payload;
try{payload=privateRead(path.join(root,'provider-account-copies',provider+'.rotation-'+intent.transactionId+'.credential'),1048576);const sha=crypto.createHash('sha256').update(auth).digest('hex');if(crypto.createHash('sha256').update(payload).digest('hex')!==intent.newSha||!(receipt.sha===intent.oldSha&&(sha===intent.oldSha||sha===intent.newSha)||receipt.sha===intent.newSha&&sha===intent.newSha))throw Error()}finally{auth.fill(0);payload?.fill(0)}
recoverPending=true;}finally{bytes.fill(0)}}
if(recoverPending){if(JSON.stringify(readJson(selectionFile))!==JSON.stringify(requestedSelection))throw Error();await waitForHealth(requestedSelection,selectionFile);}
modelPhase='account';for(const [provider,accountId]of selectedAccounts){
const receipt=accountReceipt(provider,accountId);
const auth=path.join(process.env.HOME,'.'+provider,provider==='claude'?'.credentials.json':provider==='gemini'?'oauth_creds.json':'auth.json'),b=privateRead(auth,1048576);
try{if(crypto.createHash('sha256').update(b).digest('hex')!==receipt.sha)throw Error();
if(provider==='claude'&&JSON.parse(b.toString('utf8')).kind!=='aglit-oauth-library-credential-v1'){const dir=path.join(root,'claude');if(!resumeExistingSelection){try{fs.mkdirSync(dir,{mode:448})}catch(e){if(e.code!=='EEXIST')throw e}}const st=fs.lstatSync(dir);if(!st.isDirectory()||st.isSymbolicLink()||st.uid!==owner.guestUid||(st.mode&63)||fs.realpathSync(dir)!==dir)throw Error();const target=path.join(dir,'.credentials.json');try{const old=privateRead(target,1048576);try{if(!old.equals(b))throw Error()}finally{old.fill(0)}}catch(e){if(e.code!=='ENOENT'||resumeExistingSelection)throw e;fs.writeFileSync(target,b,{flag:'wx',mode:384})}}
}finally{b.fill(0)}}
modelPhase='selection';const value=requestedSelection;const file=selectionFile;
let selectionExists=false;try{const old=readJson(file);if(JSON.stringify(old)!==JSON.stringify(value))throw Error();selectionExists=true}catch(e){if(e.code!=='ENOENT'||resumeExistingSelection)throw e}
if(!selectionExists){const temp=file+'.'+crypto.randomUUID();try{fs.writeFileSync(temp,JSON.stringify(value),{flag:'wx',mode:384});fs.renameSync(temp,file)}finally{try{fs.unlinkSync(temp)}catch(e){if(e.code!=='ENOENT')throw e}}}
if(JSON.stringify(readJson(file))!==JSON.stringify(value))throw Error();
if(!recoverPending)await waitForHealth(value,file);
if(JSON.stringify(readJson(path.join(root,'native-local-owner.json')))!==JSON.stringify(owner)||JSON.stringify(readJson(file))!==JSON.stringify(value))throw Error();process.stdout.write('selected');`;

/** Native composition only: selection/credentials already belong to the original VM.
 * The host launches no provider/browser inference process and exposes no proxy. */
export async function startCustomerGuestModelSelection(deps: {
  enrollment: NativeCustomerGuestEnrollment; sshArgs: readonly string[]; destination: string; signal: AbortSignal;
  assertLive(): Promise<void>; assertOwner(): Promise<unknown>; provider: 'codex' | 'grok' | 'gemini' | 'claude' | 'muse' | 'antigravity';
  selectedAccountId: string; browserAccountId?: string; existingAgentId?: string; employeeName: string; systemPrompt: string; model: string;
}) {
  await deps.assertLive(); await deps.assertOwner();
  if (deps.existingAgentId !== undefined && (typeof deps.existingAgentId !== 'string' || !/^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/.test(deps.existingAgentId)))
    throw new Error('Original configured employee is unavailable; reconnect this mini computer.');
  if (!/^[A-Za-z0-9][A-Za-z0-9._-]{0,63}@(10\.|192\.168\.)[0-9.]+$/.test(deps.destination)) throw new Error('Original private guest transport required');
  const lifetime = new AbortController(); let closed = false;
  const children = new Set<ReturnType<typeof spawn>>();
  const abort = () => lifetime.abort(); deps.signal.addEventListener('abort', abort, { once: true }); if (deps.signal.aborted) abort();
  const modelRpc = async (source: string, data: object, initialPhase='configuration'): Promise<string> => {
    await deps.assertLive(); await deps.assertOwner();
    if (closed || lifetime.signal.aborted) throw new Error('Guest model setup revoked');
    return new Promise((resolve, reject) => {
      const child = spawn('/usr/bin/ssh', [...deps.sshArgs, deps.destination, guestProgram(source)], { stdio: ['pipe', 'pipe', 'pipe'] });
      children.add(child); let output = '', failed = false, kill: ReturnType<typeof setTimeout> | undefined;
      let modelPhase=initialPhase,diagnostic='';let configurationFailure:CustomerGuestConfigurationFailure|undefined;
      child.stderr.on('data',bytes=>{diagnostic+=bytes.toString();if(diagnostic.length>4096){diagnostic='';return;}
        let end:number;while((end=diagnostic.indexOf('\n'))>=0){const line=diagnostic.slice(0,end);diagnostic=diagnostic.slice(end+1);
          try{const value=JSON.parse(line);configurationFailure=customerGuestConfigurationFailure(value)??configurationFailure;if(Object.keys(value).sort().join(',')==='kind,phase'&&value.kind==='aglit-guest-model-failure-v1'&&
            ['admission','owner','publisher','account','selection','health'].includes(value.phase))modelPhase=value.phase;}catch{ /* Never retain raw guest output. */ }
        }});
      const stop = () => { failed = true; child.kill('SIGTERM'); kill ??= setTimeout(() => child.kill('SIGKILL'), 2000); };
      lifetime.signal.addEventListener('abort', stop, { once: true }); if (lifetime.signal.aborted) stop();
      child.on('error', stop); child.stdin.on('error', stop); child.stdout.on('data', b => { output += b; if (output.length > 4096) stop(); });
      child.once('close', code => { if (kill) clearTimeout(kill); lifetime.signal.removeEventListener('abort', stop); children.delete(child);
        failed || code !== 0 || lifetime.signal.aborted ? reject(Object.assign(new Error(configurationFailure?.action==='browser-readiness'?'Guest browser setup verification failed':configurationFailure?'Guest employee configuration failed':'Guest model setup unavailable'),{modelFailure:{phase:modelPhase,status:code},...(configurationFailure?{configurationFailure}:{})})) : resolve(output); });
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
    const response = await modelRpc(guestPrelude + "let modelPhase='admission';const resumeExistingSelection="+JSON.stringify(deps.existingAgentId!==undefined)+";try{" + selectionProgram + "}catch{process.stderr.write(JSON.stringify({kind:'aglit-guest-model-failure-v1',phase:modelPhase})+'\\n');throw Error()}" + guestEnd, {
      installationId: owner.installationId, hostBinding: owner.hostBinding, vmId: deps.enrollment.options.vmId,
      enrollmentRevision: deps.enrollment.revision, provider: deps.provider, accountId: deps.selectedAccountId,
      model: deps.model, ...(deps.browserAccountId ? { browserAccountId: deps.browserAccountId } : {}),
    },'admission');
    if (response !== 'selected') throw new Error('Guest model selection unavailable');
    return configureCustomerGuest({ ...deps, rpc:(source,data)=>modelRpc(source,data), ownerId: owner.installationId, localInstallationId: owner.installationId,
      signal: lifetime.signal, isClosed: () => closed });
  })();
  void configuration.catch(() => close().catch(() => undefined));
  return { close, configuration };
}
