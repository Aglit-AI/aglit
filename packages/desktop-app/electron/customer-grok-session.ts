import fs from 'node:fs';
import path from 'node:path';
import {startOAuthProxyLibrary,oauthProxyLibraryRelease} from '../../model-proxy-service/src/oauth-proxy-library';

type Library=Pick<Awaited<ReturnType<typeof startOAuthProxyLibrary>>,'models'|'dispatch'|'persistRefresh'|'close'>;
type Dependencies={home:string;binding:string;legacyRoots:readonly string[];executable:string;signal:AbortSignal;
  assertOwner():Promise<unknown>;credential():Buffer;rotateCredential(bytes:Buffer):void};
type Session={binding:string;references:number;ready:Promise<Library>;closing?:Promise<void>;assertCurrent():Promise<void>;release():Promise<void>};
export type CustomerGrokSession=Library&{assertCurrent():Promise<void>};
const registryKey=Symbol.for('aglit.customer-native-grok-session-v1');
const unavailable=()=>Error('Original guest Grok session unavailable');
export class CustomerGrokLegacySessionError extends Error {
  readonly code='CUSTOMER_GROK_LEGACY_SESSION_PRESERVED';
  constructor(){super('Stop the original guest runtime and retry the AI connection. Existing Grok login data is preserved; remaining legacy data requires recovery.')}
}

/** The admitted native owner and receipt reader/writer remain the authority.
 * Share only one pinned helper across held generations of the same original
 * guest account. Each worker retains its own SDK authorization and model grants. */
export async function acquireCustomerGrokSession(deps:Dependencies):Promise<CustomerGrokSession> {
  await deps.assertOwner();deps.signal.throwIfAborted();
  if(process.platform!=='darwin'||!path.isAbsolute(deps.home)||fs.realpathSync(deps.home)!==deps.home||
      !deps.binding||deps.binding.length>4096||!path.isAbsolute(deps.executable))throw unavailable();
  const directory=fs.lstatSync(deps.home),key=path.join(deps.home,'auth.json');
  if(!directory.isDirectory()||directory.isSymbolicLink()||directory.uid!==process.getuid?.()||(directory.mode&0o077)||fs.realpathSync(key)!==key)throw unavailable();
  const binding=JSON.stringify({owner:deps.binding,executable:deps.executable,release:oauthProxyLibraryRelease});
  const hasPrivateHelper=()=>{const entries=fs.readdirSync(deps.home);if(entries.length>128)throw unavailable();return entries.some(name=>/^oauth-library-/.test(name))};
  const shared=globalThis as typeof globalThis&{[registryKey]?:Map<string,Session>};
  const registry=shared[registryKey]??=new Map<string,Session>();
  let state=registry.get(key);
  if(state?.closing){await state.closing;state=registry.get(key)}
  if(state&&state.binding!==binding)throw unavailable();
  if(!state){
    // A previous process or older worker may still own a refreshing private
    // helper. Preserve its files and refuse to seed a competing owner.
    if(hasPrivateHelper())throw new CustomerGrokLegacySessionError();
    if(!Array.isArray(deps.legacyRoots)||deps.legacyRoots.length>2)throw unavailable();
    for(const root of deps.legacyRoots){
      let st:fs.Stats;try{st=fs.lstatSync(root)}catch(error){if((error as NodeJS.ErrnoException).code==='ENOENT')continue;throw error}
      if(!st.isDirectory()||st.isSymbolicLink()||st.uid!==process.getuid?.()||(st.mode&0o077)||fs.realpathSync(root)!==root)throw new CustomerGrokLegacySessionError();
      const entries=fs.readdirSync(root);if(entries.length>128)throw new CustomerGrokLegacySessionError();
      for(const entry of entries.filter(name=>/^oauth-library-/.test(name))){
        const auth=path.join(root,entry,'auth');let names:string[];
        try{const parent=fs.lstatSync(auth);if(!parent.isDirectory()||parent.isSymbolicLink()||parent.uid!==process.getuid?.()||(parent.mode&0o077)||fs.realpathSync(auth)!==auth)throw new CustomerGrokLegacySessionError();names=fs.readdirSync(auth)}
        catch(error){if((error as NodeJS.ErrnoException).code==='ENOENT')continue;throw error}
        if(names.length>128)throw new CustomerGrokLegacySessionError();
        for(const name of names.filter(value=>value.endsWith('.json'))){
          const file=path.join(auth,name),fd=fs.openSync(file,fs.constants.O_RDONLY|fs.constants.O_NOFOLLOW);
          try{const before=fs.fstatSync(fd);if(!before.isFile()||before.nlink!==1||before.uid!==process.getuid?.()||(before.mode&0o022)||before.size<1||before.size>1048576||fs.realpathSync(file)!==file)throw new CustomerGrokLegacySessionError();
            const bytes=fs.readFileSync(fd);try{if(JSON.parse(bytes.toString('utf8'))?.type==='xai')throw new CustomerGrokLegacySessionError()}finally{bytes.fill(0)}
          }finally{fs.closeSync(fd)}
        }
      }
    }
    // Darwin O_EXLOCK, held on a stable empty inode until joined final close.
    const file=path.join(deps.home,'.aglit-refresh.lock');
    const fd=fs.openSync(file,fs.constants.O_RDWR|fs.constants.O_CREAT|fs.constants.O_NOFOLLOW|fs.constants.O_NONBLOCK|0x20,0o600);
    const lifetime=new AbortController();let closed=false;
    try{
      const lock=fs.fstatSync(fd),named=fs.lstatSync(file);
      if(!lock.isFile()||lock.uid!==process.getuid?.()||lock.nlink!==1||(lock.mode&0o777)!==0o600||lock.size!==0||lock.dev!==named.dev||lock.ino!==named.ino||fs.realpathSync(file)!==file)throw unavailable();
      const assertCurrent=async()=>{if(closed)throw unavailable();await deps.assertOwner();const d=fs.lstatSync(deps.home),s=fs.lstatSync(file),held=fs.fstatSync(fd);if(d.dev!==directory.dev||d.ino!==directory.ino||d.uid!==directory.uid||d.mode!==directory.mode||fs.realpathSync(deps.home)!==deps.home||s.dev!==lock.dev||s.ino!==lock.ino||held.dev!==lock.dev||held.ino!==lock.ino||s.uid!==lock.uid||s.nlink!==1||s.mode!==lock.mode||s.size!==0)throw unavailable()};
      const releaseLock=()=>{closed=true;lifetime.abort();fs.closeSync(fd);if(registry.get(key)===original)registry.delete(key)};
      const original:Session={binding,references:0,ready:undefined!,assertCurrent,
        async release(){if(--original.references!==0)return;original.closing=(async()=>{
          let library:Library;
          try{library=await original.ready}catch{
            // The pinned wrapper removes a private helper profile only after
            // its child has stopped and custody flush settled. Retained files
            // mean an uncertain start and keep this lock instead of retrying.
            await assertCurrent();if(hasPrivateHelper())throw unavailable();deps.credential().fill(0);releaseLock();return;
          }
          await library.close();releaseLock();
        })();await original.closing},
      };
      state=original;registry.set(key,original);
      original.ready=Promise.resolve().then(async()=>{
        await assertCurrent();const credential=deps.credential();
        try{return await startOAuthProxyLibrary({provider:'grok',executable:deps.executable,profileRoot:deps.home,signal:lifetime.signal,
          assertOwner:assertCurrent,assertCredentialOwner:assertCurrent,credential,
          persistCredential:async bytes=>{await assertCurrent();deps.rotateCredential(bytes)}})}finally{credential.fill(0)}
      });
    }catch(error){fs.closeSync(fd);throw error}
  }
  const original=state;original.references++;
  let library:Library;
  try{library=await original.ready;await original.assertCurrent();await deps.assertOwner();deps.signal.throwIfAborted()}
  catch(error){await original.release().catch(()=>undefined);throw error}
  let released=false,closing:Promise<void>|undefined;const pending=new Set<Promise<void>>();
  const live=async()=>{if(released)throw unavailable();deps.signal.throwIfAborted();await deps.assertOwner();await original.assertCurrent();if(released)throw unavailable();deps.signal.throwIfAborted()};
  const hold=()=>{let finish!:()=>void;const done=new Promise<void>(resolve=>{finish=resolve});pending.add(done);return()=>{pending.delete(done);finish()}};
  return Object.freeze({assertCurrent:live,
    async models(){const done=hold();try{await live();return await library.models()}finally{done()}},
    async persistRefresh(){const done=hold();try{await live();await library.persistRefresh()}finally{done()}},
    async dispatch(body:Buffer,signal?:AbortSignal){const done=hold();try{await live();const result=await library.dispatch(body,signal);let settled=false;
      return{response:result.response,release:async()=>{if(settled)return;settled=true;try{await result.release()}finally{done()}}}
    }catch(error){done();throw error}},
    close(){return closing??=(async()=>{released=true;await Promise.all(pending);await original.release()})()},
  });
}
