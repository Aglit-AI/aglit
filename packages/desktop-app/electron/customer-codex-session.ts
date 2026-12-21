import fs from 'node:fs';
import path from 'node:path';
import {createHash} from 'node:crypto';
import {performance} from 'node:perf_hooks';
import {setTimeout as delay} from 'node:timers/promises';
import {codexAccessTokenExpiresSoon, refreshCustomerCodexSession} from '../../model-proxy-service/src/server';

const registryKey=Symbol.for('aglit.customer-native-codex-session-v1');
const openingKey=Symbol.for('aglit.customer-native-codex-session-opening-v1');
const unavailable=()=>Error('Original guest ChatGPT session unavailable');
const lockWaitMs = 15_000;
const lockRetryMs = 50;

async function openRefreshLock(file: string, assertOwner: Dependencies['assertOwner']): Promise<number> {
  const deadline = performance.now() + lockWaitMs;
  const flags = fs.constants.O_RDWR | fs.constants.O_CREAT | fs.constants.O_NOFOLLOW | fs.constants.O_NONBLOCK | 0x20;
  for (;;) {
    await assertOwner();
    try {
      return fs.openSync(file, flags, 0o600);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'EAGAIN') throw error;
      const remaining = deadline - performance.now();
      if (remaining <= 0) {
        throw Object.assign(Error('Codex account is busy in another broker process. Retry the request.'), {
          code: 'AGLIT_CODEX_REFRESH_BUSY',
        });
      }
      await delay(Math.min(lockRetryMs, remaining));
    }
  }
}
export function parseCustomerCodexSessionCredential(bytes:Buffer,accountId?:string):{account_id:string;access_token:string;refresh_token:string;id_token:string} {
  if(!Buffer.isBuffer(bytes)||bytes.length<1||bytes.length>1048576)throw unavailable();let value:any;
  try{value=JSON.parse(bytes.toString('utf8'))}catch{throw unavailable()}
  if(value.auth_mode!=='chatgpt'||value.OPENAI_API_KEY||!value.tokens||
      ['account_id','access_token','refresh_token','id_token'].some(key=>typeof value.tokens[key]!=='string'||!value.tokens[key]||value.tokens[key].length>(key==='account_id'?256:65536)||/[\x00-\x20\x7f]/.test(value.tokens[key]))||
      accountId&&value.tokens.account_id!==accountId)throw unavailable();
  return value.tokens;
}
function tokenEmail(token: string, accountId: string): string | null {
  let claims;
  try {
    claims = JSON.parse(Buffer.from(token.split('.')[1], 'base64url').toString('utf8'));
  } catch {
    return null;
  }
  const workspace = claims?.['https://api.openai.com/auth']?.chatgpt_account_id;
  if (typeof workspace === 'string' && workspace !== accountId) throw unavailable();
  const email = claims?.email ?? claims?.['https://api.openai.com/profile']?.email;
  return claims?.email_verified !== false && typeof email === 'string' && email.length <= 254 &&
    /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) ? email.toLowerCase() : null;
}

/** Identity from the original provider credentials, independent of editable account labels. */
export function codexSessionEmail(tokens: ReturnType<typeof parseCustomerCodexSessionCredential>): string | null {
  const accessEmail = tokenEmail(tokens.access_token, tokens.account_id);
  const idEmail = tokenEmail(tokens.id_token, tokens.account_id);
  if (accessEmail && idEmail && accessEmail !== idEmail) throw unavailable();
  return accessEmail ?? idEmail;
}
export class CustomerCodexLegacySessionError extends Error {
  readonly code='CUSTOMER_CODEX_LEGACY_SESSION_PRESERVED';
  constructor(){super('Stop the original guest runtime and retry the AI connection. Existing login data is preserved; remaining legacy data requires recovery.')}
}
type Dependencies={home:string;binding:string;email?:string;legacyRoots:readonly string[];assertOwner():Promise<unknown>;credential():Buffer|Promise<Buffer>;rotateCredential(bytes:Buffer):void};
type Session={binding:string;home:string;references:number;closing?:Promise<void>;assertCurrent():Promise<void>;credential():Promise<Buffer>;refresh():Promise<boolean>;close():Promise<void>};
export type CustomerCodexSession={readonly home:string;assertCurrent():Promise<void>;credential():Promise<Buffer>;refresh():Promise<boolean>;close():Promise<void>};

/** One refresh at a time per account. Within this process the session below is
 * shared; across processes (Dev and Staging on one Mac) an exclusive file lock is
 * held for the length of a refresh only, so no app keeps another off the account. No credential copy
 * or claimed account grants access: callers retain the admitted guest owner and
 * private receipt reader/writer, and every request retains SDK authorization. */
export async function acquireCustomerCodexSession(deps:Dependencies):Promise<CustomerCodexSession> {
  await deps.assertOwner();
  if(process.platform!=='darwin'||!path.isAbsolute(deps.home)||fs.realpathSync(deps.home)!==deps.home||!deps.binding||deps.binding.length>4096)throw unavailable();
  const directory=fs.lstatSync(deps.home);
  if(!directory.isDirectory()||directory.isSymbolicLink()||directory.uid!==process.getuid?.())throw unavailable();
  if (directory.mode & 0o077) throw Object.assign(
    Error('Codex refresh requires a private account directory (mode 0700).'),
    { code: 'CODEX_HOME_NOT_PRIVATE' });
  const shared=globalThis as typeof globalThis&{[registryKey]?:Map<string,Session>;[openingKey]?:Map<string,Promise<void>>};
  const registry=shared[registryKey]??=new Map<string,Session>();
  const openings=shared[openingKey]??=new Map<string,Promise<void>>();
  // Publish the in-process reservation before credential loading yields.
  // Otherwise a second request can contend with this process's own Darwin lock.
  let opening:Promise<void>|undefined;
  while((opening=openings.get(deps.home)))await opening;
  let finishOpening!:()=>void;
  openings.set(deps.home,new Promise<void>(resolve=>{finishOpening=resolve}));
  try{return await openCustomerCodexSession(deps,directory,registry)}
  finally{openings.delete(deps.home);finishOpening()}
}

async function openCustomerCodexSession(deps:Dependencies,directory:fs.Stats,registry:Map<string,Session>):Promise<CustomerCodexSession> {
  let state=registry.get(deps.home);
  if(state?.closing){await state.closing;state=registry.get(deps.home)}
  if(state&&state.binding!==deps.binding)throw unavailable();
  if(!state){
    // Older admitted workers did not share this lock. Their private temporary
    // account home is positive evidence of a possibly live refresh owner.
    // Never delete/adopt it or start another owner during a generation change.
    if(!Array.isArray(deps.legacyRoots)||deps.legacyRoots.length>2)throw unavailable();
    for(const root of deps.legacyRoots){
      let st:fs.Stats;try{st=fs.lstatSync(root)}catch(error){if((error as NodeJS.ErrnoException).code==='ENOENT')continue;throw error}
      if(!st.isDirectory()||st.isSymbolicLink()||st.uid!==process.getuid?.()||(st.mode&0o077)||fs.realpathSync(root)!==root)throw new CustomerCodexLegacySessionError();
      const entries=fs.readdirSync(root);if(entries.length>128)throw new CustomerCodexLegacySessionError();
      for(const entry of entries.filter(name=>/^account-[A-Za-z0-9]+$/.test(name))){
        try{fs.lstatSync(path.join(root,entry,'auth.json'))}catch(error){if((error as NodeJS.ErrnoException).code==='ENOENT')continue;throw error}
        throw new CustomerCodexLegacySessionError();
      }
    }
    // O_EXLOCK=0x20 and O_NONBLOCK=0x04 in Darwin sys/fcntl.h. The lock is taken
    // only while a sign-in is refreshed, so every app on this Mac can use the account.
    // Keep the empty 0600 lock file in place; unlinking it would let two apps lock
    // different inodes.
    const file=path.join(deps.home,'.aglit-refresh.lock');
    let pending:Promise<boolean>|undefined,closed=false,stopping=false;
    let periodic:Promise<void>|undefined;
    let interval:ReturnType<typeof setInterval>|undefined;
    {
      const currentDirectory = fs.lstatSync(deps.home);
      if (currentDirectory.dev !== directory.dev || currentDirectory.ino !== directory.ino ||
          currentDirectory.uid !== directory.uid || currentDirectory.mode !== directory.mode ||
          fs.realpathSync(deps.home) !== deps.home) throw unavailable();
      const initial=await deps.credential();let accountId:string|undefined;
      const validate=(bytes:Buffer)=>{
        const tokens = parseCustomerCodexSessionCredential(bytes, accountId);
        if (deps.email && codexSessionEmail(tokens) !== deps.email) throw unavailable();
        return tokens;
      };
      try{accountId=validate(initial).account_id}finally{initial.fill(0)}
      const assertCurrent=async()=>{if(closed)throw unavailable();await deps.assertOwner();const d=fs.lstatSync(deps.home);if(d.dev!==directory.dev||d.ino!==directory.ino||d.uid!==directory.uid||d.mode!==directory.mode||fs.realpathSync(deps.home)!==deps.home)throw unavailable()};
      const refresh=()=>pending??=(async()=>{
        await assertCurrent();
        const digest=(bytes:Buffer)=>createHash('sha256').update(bytes).digest('hex');
        const before = await deps.credential();
        let seen: string;
        try { seen = digest(before); } finally { before.fill(0); }
        const fd=await openRefreshLock(file,deps.assertOwner);
        try{
        const held=fs.fstatSync(fd),named=fs.lstatSync(file);
        if(!held.isFile()||held.uid!==process.getuid?.()||held.nlink!==1||(held.mode&0o777)!==0o600||held.size!==0||held.dev!==named.dev||held.ino!==named.ino||fs.realpathSync(file)!==file)throw unavailable();
        const current = await deps.credential();
        let previousIdToken: string;
        try {
          previousIdToken = validate(current).id_token;
          // Another app on this Mac refreshed while this one waited: use its result.
          if (digest(current) !== seen) return true;
        } finally { current.fill(0); }
        const passed=await refreshCustomerCodexSession(deps.home,async bytes=>{
          await assertCurrent();
          const renewed = validate(bytes);
          if (deps.email && renewed.id_token === previousIdToken &&
              tokenEmail(renewed.access_token, renewed.account_id) !== deps.email) throw unavailable();
          if (codexAccessTokenExpiresSoon(renewed.access_token)) throw unavailable();
          deps.rotateCredential(bytes);
          const saved=await deps.credential();try{validate(saved);if(createHash('sha256').update(saved).digest('hex')!==createHash('sha256').update(bytes).digest('hex'))throw unavailable()}finally{saved.fill(0)}
        });
        await assertCurrent();return passed;
        }finally{fs.closeSync(fd)}
      })().finally(()=>{pending=undefined});
      state={binding:deps.binding,home:deps.home,references:0,assertCurrent,refresh,
        async credential() {
          await assertCurrent();
          if (pending) await pending;
          let bytes = await deps.credential();
          try {
            if (codexAccessTokenExpiresSoon(validate(bytes).access_token)) {
              bytes.fill(0);
              if (!await refresh()) throw unavailable();
              bytes = await deps.credential();
              if (codexAccessTokenExpiresSoon(validate(bytes).access_token)) throw unavailable();
            }
            return bytes;
          } catch {
            bytes.fill(0);
            throw unavailable();
          }
        },
        async close(){stopping=true;if(interval)clearInterval(interval);await periodic;await pending?.catch(()=>undefined);closed=true},
      };
      const original=state;
      // The existing lock owner checks expiry while a native session is retained.
      // Reuse credential() so refresh remains single-flight and account-scoped.
      interval=setInterval(()=>{
        if(stopping||periodic)return;
        periodic=(async()=>{const bytes=await original.credential();bytes.fill(0)})()
          .catch(()=>undefined).finally(()=>{periodic=undefined});
      },60000);
      interval.unref();
      registry.set(deps.home,state);
    }
  }
  const original=state;let released=false;
  const close=async()=>{if(released)return;released=true;if(--original.references===0){original.closing=original.close();try{await original.closing}finally{if(registry.get(deps.home)===original)registry.delete(deps.home)}}};
  const live=async()=>{if(released)throw unavailable();await deps.assertOwner();await original.assertCurrent()};
  // Reserve this reference before validation yields to an existing holder's close.
  original.references++;
  try{await live()}catch(error){await close();throw error}
  return Object.freeze({home:original.home,assertCurrent:live,
    async credential(){await live();return original.credential()},async refresh(){await live();return original.refresh()},
    close,
  });
}
