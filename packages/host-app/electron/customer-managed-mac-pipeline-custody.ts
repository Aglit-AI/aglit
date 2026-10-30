import {createHash, verify} from 'node:crypto';
import {spawnSync} from 'node:child_process';
const contract = require('../../host-setup-shared/src/contracts/original-mac-host-custody.cjs');

export type ManagedMacPipelineCustodySource = Readonly<{
  assertOriginal(): void;
  devicePublicKey: string;
  exchange(input: unknown, signal: AbortSignal): Promise<any>;
  observe(request: unknown): unknown;
}>;

/** Same process/cwd census as the retained original custody fence. No command
 * text, path, account material or environment is returned to the guest. */
export function observeOriginalMacHostInventory() {
  const run = (command: string, args: string[]) => {
    const result = spawnSync(command, args, {encoding:'utf8',timeout:10000,maxBuffer:4*1024*1024,
      env:{PATH:'/usr/bin:/bin:/usr/sbin:/sbin'},stdio:['ignore','pipe','pipe']});
    if (result.error || result.status !== 0) throw Error('Original physical host inventory unavailable');
    return result.stdout;
  };
  const lines = run('/bin/ps',['-axo','pid=,ppid=,command=']).split('\n').filter(line=>line.trim());
  if (!lines.length || lines.length > 8192) throw Error('Bounded original physical host inventory required');
  const rows = lines.map(line=>{
    const item=/^\s*(\d+)\s+(\d+)\s+(.+)$/.exec(line);
    if(!item||!item[3].trim()||![item[1],item[2]].every(value=>Number.isSafeInteger(Number(value))))throw Error('Complete original physical host inventory required');
    return {pid:Number(item[1]),ppid:Number(item[2]),command:item[3]};
  });
  if(new Set(rows.map(row=>row.pid)).size!==rows.length)throw Error('Unique original physical process inventory required');
  const cwd = new Map<number,string>(); let pid: number | undefined, descriptor=false;
  for (const line of run('/usr/sbin/lsof',['-n','-P','-d','cwd','-Fpn']).split('\n')) {
    if (/^p\d+$/.test(line)) {pid=Number(line.slice(1));descriptor=false;}
    else if(line==='fcwd'&&pid!==undefined)descriptor=true;
    else if (line.startsWith('n') && pid!==undefined && descriptor && !cwd.has(pid)) {cwd.set(pid,line.slice(1));descriptor=false;}
    else if(line.trim())throw Error('Complete original physical working-directory inventory required');
  }
  const native=/(?:package-cd(?:-launcher|-controller)?\.cjs|device-pipeline-command\.(?:cjs|js)|heavy-deploy|host-takeover|scripts\/[^\s]*(?:release|deploy|build|pipeline)[^\s]*\.(?:cjs|mjs|js|py)|\b(?:build|pipeline):(?:windows|mac|ios|android|deploy|install)\b)/i;
  const candidate=/\b(?:node|pnpm|npm|yarn|python3?|bash|zsh|sh|xcodebuild|swift|cargo|rustc|clang|cmake|ninja|gradle|java|dotnet|msbuild)(?:\s|$)/i;
  const owners=rows.filter(row=>native.test(row.command)||candidate.test(row.command)&&
    (!cwd.has(row.pid)||/(?:\/aglit-ai(?:\/|$)|\/aglit-task-worktrees(?:\/|$)|\/\.aglit-ai\/package-cd(?:\/|$))/.test(cwd.get(row.pid)!)));
  return {ownerCount:owners.length,inventorySha256:createHash('sha256').update(JSON.stringify({rows,cwd:[...cwd]})).digest('hex')};
}

/** Native main owns the timer and its joined SSH children. Reads and deliveries
 * use only the already enrolled original VM; neither path admits package work. */
export function mountManagedMacPipelineCustody(source: ManagedMacPipelineCustodySource) {
  let stopped=false,busy:Promise<void>|undefined,failed=false;
  const abort=new AbortController();
  const tick=()=>{
    if(stopped||busy)return;
    busy=(async()=>{
      source.assertOriginal();
      const wire=await source.exchange({action:'read'},abort.signal);
      if(wire?.request===null&&Object.keys(wire).join(',')==='request')return;
      if(!wire||Object.keys(wire).sort().join(',')!=='guestSignature,request'||typeof wire.request!=='string'||typeof wire.guestSignature!=='string'||wire.request.length>8192||wire.guestSignature.length>16384)
        throw Error('Original guest custody challenge unavailable');
      const bytes=Buffer.from(wire.request,'base64'),request=contract.parse('request',JSON.parse(bytes.toString('utf8')));
      if(!bytes.equals(contract.canonical('request',request))||request.expiresAt<Date.now()||request.createdAt-Date.now()>2000||
        !verify('RSA-SHA256',bytes,source.devicePublicKey,Buffer.from(wire.guestSignature,'base64')))
        throw Error('Original guest custody challenge denied');
      source.assertOriginal();
      const envelope=contract.parse('envelope',source.observe(request));
      const delivery=await source.exchange({action:'deliver',envelope},abort.signal);
      if(!delivery||Object.keys(delivery).join(',')!=='stored'||delivery.stored!==true)throw Error('Original host custody delivery unconfirmed');
      source.assertOriginal();failed=false;
    })().catch(()=>{if(!stopped&&!failed){failed=true;console.warn('[Pipelines] Original native host custody observation unavailable.');}})
      .finally(()=>{busy=undefined;});
  };
  const timer=setInterval(tick,2000);timer.unref();tick();
  return {async close(){stopped=true;clearInterval(timer);abort.abort();await busy;}};
}

/** Fixed receiver: the original enrolled SSH account reads its own challenge
 * and atomically stores only a bounded signed observation. No caller paths. */
export const managedMacPipelineCustodyReceiver=String.raw`import os,sys,json,stat,time,subprocess,hashlib,base64
root=os.path.expanduser('~/.aglit-ai/pipelines/device/original-host-custody')
uid=os.getuid()
if uid!=501: raise RuntimeError('Original guest user required')
expected=json.loads(sys.argv[1])
if sorted(expected)!=['deviceFingerprint','deviceId'] or not isinstance(expected['deviceId'],str) or len(expected['deviceId'])!=16 or not isinstance(expected['deviceFingerprint'],str) or len(expected['deviceFingerprint'])!=64: raise RuntimeError('Original native enrollment required')
for p in [os.path.dirname(root),root]:
 try: s=os.lstat(p)
 except FileNotFoundError: print('{"request":null}');sys.exit(0)
 if not stat.S_ISDIR(s.st_mode) or stat.S_ISLNK(s.st_mode) or s.st_uid!=uid or s.st_mode&0o077 or os.path.realpath(p)!=p: raise RuntimeError('Original private custody directory required')
def stamp(s): return (s.st_dev,s.st_ino,s.st_mode,s.st_uid,s.st_nlink,s.st_size,s.st_mtime_ns,s.st_ctime_ns)
def read(p,maximum):
 fd=os.open(p,os.O_RDONLY|os.O_NOFOLLOW)
 try:
  s=os.fstat(fd)
  if not stat.S_ISREG(s.st_mode) or s.st_uid!=uid or s.st_nlink!=1 or s.st_mode&0o077 or not 0<s.st_size<=maximum: raise RuntimeError('Private custody file required')
  b=os.read(fd,maximum+1)
  if len(b)!=s.st_size or stamp(s)!=stamp(os.fstat(fd)) or stamp(s)!=stamp(os.lstat(p)): raise RuntimeError('Custody file changed')
  return b
 finally: os.close(fd)
raw=sys.stdin.buffer.read(16385)
if len(raw)>16384: raise RuntimeError('Bounded custody exchange required')
body=json.loads(raw)
if not isinstance(body,dict) or sorted(body)!=(['action'] if body.get('action')=='read' else ['action','envelope']) or body.get('action') not in ['read','deliver']: raise RuntimeError('Closed custody exchange required')
try: requestBytes=read(root+'/request.json',4096)
except FileNotFoundError: print('{"request":null}');sys.exit(0)
request=json.loads(requestBytes)
if sorted(request)!=['bootSession','createdAt','deviceId','expiresAt','kind','nonce'] or request['kind']!='aglit-original-host-custody-request-v1' or request['deviceId']!=expected['deviceId'] or request['expiresAt']-request['createdAt']!=90000: raise RuntimeError('Original custody request required')
boot=subprocess.check_output(['/usr/sbin/sysctl','-n','kern.bootsessionuuid'],timeout=5).decode().strip()
if request['bootSession']!=boot or request['expiresAt']<int(time.time()*1000): print('{"request":null}');sys.exit(0)
if body['action']=='read':
 key=read(os.path.expanduser('~/Library/Application Support/Aglit AI/app-rsa-key.pem'),65536)
 public=subprocess.run(['/usr/bin/openssl','pkey','-pubout','-outform','DER'],input=key,capture_output=True,timeout=5,check=True).stdout
 if hashlib.sha256(public).hexdigest()!=expected['deviceFingerprint']: raise RuntimeError('Original guest key required')
 signature=subprocess.run(['/usr/bin/openssl','dgst','-sha256','-sign',os.path.expanduser('~/Library/Application Support/Aglit AI/app-rsa-key.pem')],input=requestBytes,capture_output=True,timeout=5,check=True).stdout
 del key
 print(json.dumps({'request':base64.b64encode(requestBytes).decode(),'guestSignature':base64.b64encode(signature).decode()}));sys.exit(0)
envelope=body['envelope']
if not isinstance(envelope,dict) or sorted(envelope)!=['proof','signature'] or not isinstance(envelope['signature'],str) or not 64<=len(envelope['signature'])<=8192: raise RuntimeError('Signed custody envelope required')
proof=envelope['proof']
if not isinstance(proof,dict) or sorted(proof)!=['bootSession','deviceId','enrollmentSha256','inventorySha256','kind','nonce','observedAt','ownerCount','physicalHost','physicalHostUuid'] or proof['kind']!='aglit-original-host-custody-proof-v1' or any(proof[k]!=request[k] for k in ['deviceId','nonce','bootSession']) or abs(int(time.time()*1000)-proof['observedAt'])>5000: raise RuntimeError('Current original custody proof required')
if requestBytes!=read(root+'/request.json',4096): raise RuntimeError('Original custody request changed')
encoded=(json.dumps(envelope,separators=(',',':'))+'\n').encode()
if len(encoded)>16384: raise RuntimeError('Bounded custody receipt required')
temporary=root+'/response-'+os.urandom(16).hex()+'.tmp';fd=os.open(temporary,os.O_WRONLY|os.O_CREAT|os.O_EXCL|os.O_NOFOLLOW,0o600)
try: os.write(fd,encoded);os.fsync(fd)
finally: os.close(fd)
os.replace(temporary,root+'/response.json');print('{"stored":true}')
`;
