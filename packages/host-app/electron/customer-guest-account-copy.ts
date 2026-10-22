import fs from 'node:fs';
import { isIP } from 'node:net';
import { spawn } from 'node:child_process';
import type { CustomerLocalOsPrincipal } from './customer-local-os-owner';
import { customerMacLocalProviders, type CustomerLocalProvider } from '../../host-setup-shared/src/contracts/customer-local-setup-contract';
import type { LocalMacGuestOptions } from './local-mac-guest';
import { customerGuestSshOptions } from './customer-mac-guest-provisioning';
import { guestProgram } from './customer-guest-configuration';

export type CustomerGuestAccountReceipt = { provider: CustomerLocalProvider; accountId: string; state: 'ready' };

/** Fixed vendor homes only. No caller-supplied guest paths, commands or credential destinations. */
export const customerGuestAccountCopyProgram = `
const fs=require('fs'),os=require('os'),path=require('path'),crypto=require('crypto'),cp=require('child_process');
let input=Buffer.alloc(0);process.stdin.on('data',b=>{if(input.length+b.length>4194304)process.exit(1);const next=Buffer.concat([input,b]);input.fill(0);input=next});
process.stdin.on('end',()=>{try{
const d=JSON.parse(input.toString('utf8'));input.fill(0);
const uuid=x=>typeof x==='string'&&/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/.test(x);
if(Object.keys(d).sort().join(',')!=='accounts,hostBinding,installationId,version,vmId'||d.version!==1||!uuid(d.installationId)||typeof d.hostBinding!=='string'||!d.hostBinding||d.hostBinding.length>256||!/^aglit-[0-9a-f-]{36}$/.test(d.vmId)||!Array.isArray(d.accounts)||!d.accounts.length||d.accounts.length>${customerMacLocalProviders.length})throw Error();
const home=fs.realpathSync(os.homedir());const uid=process.getuid();
const check=(p,dir,privateMode=true)=>{const s=fs.lstatSync(p);if(s.isSymbolicLink()||s.uid!==uid||(s.mode&(privateMode?63:18))||(dir?!s.isDirectory():!s.isFile()||s.nlink!==1)||fs.realpathSync(p)!==p)throw Error();return s};
check(home,true,false);
const parent=path.join(home,'Library/Application Support/Aglit Customer Guest'),root=path.join(parent,'profile');check(parent,true);check(root,true);
const stamp=s=>[s.dev,s.ino,s.size,s.mtimeMs,s.ctimeMs,s.uid,s.mode,s.nlink].join(':');
const privateRead=(file,maximum)=>{const before=check(file,false);if(before.size<1||before.size>maximum)throw Error();const fd=fs.openSync(file,fs.constants.O_RDONLY|fs.constants.O_NOFOLLOW);let bytes;try{if(stamp(before)!==stamp(fs.fstatSync(fd)))throw Error();bytes=fs.readFileSync(fd);if(stamp(before)!==stamp(fs.fstatSync(fd))||stamp(before)!==stamp(check(file,false)))throw Error();return bytes}catch(e){bytes?.fill(0);throw e}finally{fs.closeSync(fd)}};
const ownerFile=path.join(root,'native-local-owner.json');const ownerStamp=stamp(check(ownerFile,false));const ownerBytes=privateRead(ownerFile,4096);let owner;
try{owner=JSON.parse(ownerBytes.toString('utf8'))}finally{ownerBytes.fill(0)}
if(!uid||!/^VirtualMac[0-9,]+$/.test(cp.execFileSync('/usr/sbin/sysctl',['-n','hw.model'],{encoding:'utf8',timeout:5000,maxBuffer:256}).trim())||Object.keys(owner).sort().join(',')!=='enrollmentRevision,guestUid,hostBinding,installationId,kind,vmId'||owner.kind!=='customer-local-guest-owner-v1'||owner.guestUid!==uid||!uuid(owner.enrollmentRevision)||['installationId','hostBinding','vmId'].some(k=>owner[k]!==d[k]))throw Error();
const assertOwner=()=>{if(ownerStamp!==stamp(check(ownerFile,false)))throw Error()};
assertOwner();
const ledger=path.join(root,'provider-account-copies');try{fs.mkdirSync(ledger,{mode:448})}catch(e){if(e.code!=='EEXIST')throw e}check(ledger,true);
const seen=new Set(),receipts=[];
for(const a of d.accounts){
if(!a||Object.keys(a).sort().join(',')!=='accountId,credential,provider'||!['codex','claude','grok','gemini','muse','antigravity'].includes(a.provider)||seen.has(a.provider)||!uuid(a.accountId)||typeof a.credential!=='string'||!a.credential||a.credential.length>1398104||!/^[A-Za-z0-9+/]+={0,2}$/.test(a.credential))throw Error();seen.add(a.provider);
const bytes=Buffer.from(a.credential,'base64');a.credential='';
try{
if(!bytes.length||bytes.length>1048576)throw Error();const auth=JSON.parse(bytes.toString('utf8'));
if(['grok','muse','antigravity','claude'].includes(a.provider)&&auth.kind==='aglit-oauth-library-credential-v1'){if(Object.keys(auth).sort().join(',')!=='auth,kind,provider'||auth.kind!=='aglit-oauth-library-credential-v1'||auth.provider!==a.provider||!auth.auth||auth.auth.type!=={grok:'xai',muse:'meta',antigravity:'antigravity',claude:'claude'}[a.provider])throw Error()}
else if(a.provider==='codex'){if(auth.auth_mode!=='chatgpt'||!auth.tokens?.access_token||!auth.tokens?.refresh_token||!auth.tokens?.id_token)throw Error()}
else if(a.provider==='claude'){if(!auth.claudeAiOauth?.accessToken||!auth.claudeAiOauth?.refreshToken)throw Error()}
else if(a.provider==='gemini'){if(!auth.access_token||!auth.refresh_token||!Number.isFinite(auth.expiry_date))throw Error()}
else{if(Object.keys(auth).join(',')!=='https://auth.x.ai'||!auth['https://auth.x.ai'].key||!auth['https://auth.x.ai'].refresh_token)throw Error()}
const dir=path.join(home,{codex:'.codex',claude:'.claude',grok:'.grok',gemini:'.gemini',muse:'.muse',antigravity:'.antigravity'}[a.provider]);
try{fs.mkdirSync(dir,{mode:448})}catch(e){if(e.code!=='EEXIST')throw e}check(dir,true,false);
const file=path.join(dir,a.provider==='claude'?'.credentials.json':a.provider==='gemini'?'oauth_creds.json':'auth.json');
const record=path.join(ledger,a.provider+'.json');let saved;
try{const st=check(record,false);if(st.size>4096)throw Error();const fd=fs.openSync(record,fs.constants.O_RDONLY|fs.constants.O_NOFOLLOW);try{saved=JSON.parse(fs.readFileSync(fd,'utf8'))}finally{fs.closeSync(fd)}}catch(e){if(e.code!=='ENOENT')throw e}
const sha=crypto.createHash('sha256').update(bytes).digest('hex');
if(saved&&(Object.keys(saved).sort().join(',')!=='accountId,hostBinding,installationId,provider,sha,state,version,vmId'||saved.version!==1||saved.installationId!==d.installationId||saved.hostBinding!==d.hostBinding||saved.vmId!==d.vmId||saved.accountId!==a.accountId||saved.provider!==a.provider||!/^[a-f0-9]{64}$/.test(saved.sha)||!['seeding','ready'].includes(saved.state)))throw Error();
if(!saved){try{fs.lstatSync(file);throw Error()}catch(e){if(e.code!=='ENOENT')throw e}fs.chmodSync(dir,448);check(dir,true);saved={version:1,installationId:d.installationId,hostBinding:d.hostBinding,vmId:d.vmId,provider:a.provider,accountId:a.accountId,sha,state:'seeding'};fs.writeFileSync(record,JSON.stringify(saved),{flag:'wx',mode:384})}
if(saved.state==='seeding'){
if(saved.sha!==sha)throw Error();try{const fd=fs.openSync(file,fs.constants.O_WRONLY|fs.constants.O_CREAT|fs.constants.O_EXCL|fs.constants.O_NOFOLLOW,384);try{fs.writeFileSync(fd,bytes);fs.fsyncSync(fd)}finally{fs.closeSync(fd)}}catch(e){if(e.code!=='EEXIST')throw e;const st=check(file,false);if(st.size>1048576)throw Error();const fd=fs.openSync(file,fs.constants.O_RDONLY|fs.constants.O_NOFOLLOW);let old;try{old=fs.readFileSync(fd);if(crypto.createHash('sha256').update(old).digest('hex')!==sha)throw Error()}finally{old?.fill(0);fs.closeSync(fd)}}
const temp=record+'.'+crypto.randomUUID();try{fs.writeFileSync(temp,JSON.stringify({...saved,state:'ready'}),{flag:'wx',mode:384});fs.renameSync(temp,record)}finally{try{fs.unlinkSync(temp)}catch(e){if(e.code!=='ENOENT')throw e}}
}assertOwner();
const installed=privateRead(file,1048576);try{if(crypto.createHash('sha256').update(installed).digest('hex')!==(saved.state==='ready'?saved.sha:sha))throw Error()}finally{installed.fill(0)}
receipts.push({provider:a.provider,accountId:a.accountId,state:'ready'});
}finally{bytes.fill(0)}
}
assertOwner();process.stdout.write(JSON.stringify({receipts}));
}catch{input.fill(0);process.exitCode=1}});`;

export async function copyCustomerGuestAccounts(deps: {
  principal: CustomerLocalOsPrincipal;
  options: Readonly<LocalMacGuestOptions>;
  guestIp: string;
  accounts: readonly { provider: CustomerLocalProvider; accountId: string }[];
  credential: (accountId: string, provider: CustomerLocalProvider) => Buffer;
  assertLive: () => Promise<unknown>;
  signal: AbortSignal;
}): Promise<CustomerGuestAccountReceipt[]> {
  const live = async () => {
    if (deps.signal.aborted) throw new Error('Account copy cancelled');
    await deps.assertLive();
  };
  await live();
  if (deps.principal.kind !== 'customer-local-os-v1' || deps.principal.uid !== process.getuid?.() ||
      !/^aglit-[0-9a-f-]{36}$/.test(deps.options.vmId) || !/^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/.test(deps.options.sshUser) ||
      isIP(deps.guestIp) !== 4 || !(deps.guestIp.startsWith('10.') || deps.guestIp.startsWith('192.168.')) ||
      !deps.accounts.length || deps.accounts.length > customerMacLocalProviders.length || new Set(deps.accounts.map(a => a.provider)).size !== deps.accounts.length ||
      deps.accounts.some(a => !customerMacLocalProviders.includes(a.provider) ||
        !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/.test(a.accountId)))
    throw new Error('Owned VM account copy unavailable');
  for (const file of [deps.options.sshIdentityFile, deps.options.sshKnownHostsFile]) {
    const st = fs.lstatSync(file);
    if (!st.isFile() || st.isSymbolicLink() || st.uid !== process.getuid?.() || (st.mode & 0o077) || st.nlink !== 1)
      throw new Error('Private pinned VM enrollment required');
  }
  const credentials: Buffer[] = [];
  let payload: Buffer | undefined;
  try {
    const accounts = deps.accounts.map(a => {
      const credential = deps.credential(a.accountId, a.provider); credentials.push(credential);
      if (!credential.length || credential.length > 1024 * 1024) throw new Error('Provider credential unavailable');
      return { ...a, credential: credential.toString('base64') };
    });
    payload = Buffer.from(JSON.stringify({ version: 1, installationId: deps.principal.installationId,
      hostBinding: deps.principal.hostBinding, vmId: deps.options.vmId, accounts }));
    if (payload.length > 4194304) throw new Error('Provider credential unavailable');
    await live();
    const result = await new Promise<string>((resolve, reject) => {
      const child = spawn('/usr/bin/ssh', ['-F', '/dev/null', ...customerGuestSshOptions(deps.options),
        `${deps.options.sshUser}@${deps.guestIp}`, guestProgram(customerGuestAccountCopyProgram)], { stdio: ['pipe', 'pipe', 'ignore'] });
      let output = ''; let failed = false; let kill: ReturnType<typeof setTimeout> | undefined;
      const abort = () => { failed = true; child.kill('SIGTERM'); kill ??= setTimeout(() => child.kill('SIGKILL'), 2000); };
      deps.signal.addEventListener('abort', abort, { once: true });
      if (deps.signal.aborted) abort();
      let checking = false;
      const ownership = setInterval(() => {
        if (checking) return; checking = true;
        void live().catch(abort).finally(() => { checking = false; });
      }, 1000);
      child.stdout.on('data', b => { output += b.toString(); if (output.length > 4096) abort(); });
      child.stdin.on('error', abort); child.on('error', abort);
      child.once('close', code => {
        clearInterval(ownership); if (kill) clearTimeout(kill);
        deps.signal.removeEventListener('abort', abort);
        failed || code !== 0 ? reject(new Error('Owned VM account copy unavailable')) : resolve(output);
      });
      child.stdin.end(payload);
    });
    await live();
    const parsed = JSON.parse(result);
    if (Object.keys(parsed).join(',') !== 'receipts' || !Array.isArray(parsed.receipts) || parsed.receipts.length !== deps.accounts.length ||
        parsed.receipts.some((r: CustomerGuestAccountReceipt, i: number) => !r || Object.keys(r).sort().join(',') !== 'accountId,provider,state' ||
          r.provider !== deps.accounts[i].provider || r.accountId !== deps.accounts[i].accountId || r.state !== 'ready'))
      throw new Error('Owned VM account copy unavailable');
    return parsed.receipts;
  } catch { throw new Error('Owned VM account copy unavailable or cancelled'); }
  finally { payload?.fill(0); credentials.forEach(c => c.fill(0)); }
}
