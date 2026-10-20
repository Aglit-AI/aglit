#!/usr/bin/env node
import { spawnSync, execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import auth from '../../../scripts/deploy/cloudflare-deploy-auth.cjs';
import { verifyBuildManifest } from './deployment-bundle.mjs';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '../../..');
const git = args => execFileSync('git', args, { cwd: root, encoding: 'utf8' }).trim();
const source = git(['rev-parse', 'HEAD']);
if (git(['status', '--porcelain', '--untracked-files=normal']) ||
    process.env.AGLIT_PACKAGE_CD_SOURCE_COMMIT !== undefined &&
    process.env.AGLIT_PACKAGE_CD_SOURCE_COMMIT !== source) {
  throw new Error('Model release requires its exact clean package source checkout.');
}
git(['fetch', '--quiet', 'origin', 'master']);
git(['merge-base', '--is-ancestor', source, 'origin/master']);
const built = verifyBuildManifest(root, source);
const serverHash = createHash('sha256')
  .update(readFileSync(join(root, 'packages/model-proxy-service/dist/src/server.js'))).digest('hex');
const env = { ...process.env, MODEL_PROXY_SOURCE_COMMIT: source };
env.CLOUDFLARE_API_TOKEN = auth.resolveCloudflareDeployToken();
env.CLOUDFLARE_ACCOUNT_ID ||= '8ccd8a0c0c37fbe50594937c55680004';
env.MODEL_PROXY_CLOUDFLARE_TUNNEL_ID ||= '0f2a01cc-7d67-4f11-a034-c7fef06470b3';
env.MODEL_PROXY_PUBLIC_HOSTNAME ||= 'models.aglit.ai';
// Worktrees use the original operator credential file in place, never a copy.
if (!env.AGLIT_REMOTE_WORKER_IDENTITY_PRIVATE_KEY) {
  const common = git(['rev-parse', '--path-format=absolute', '--git-common-dir']);
  const file = process.env.MODEL_PROXY_SIGNER_ENV_FILE || join(dirname(common), '.env.production');
  const line = readFileSync(file, 'utf8').split(/\r?\n/)
    .find(line => /^AGLIT_REMOTE_WORKER_IDENTITY_PRIVATE_KEY\s*=/.test(line));
  env.AGLIT_REMOTE_WORKER_IDENTITY_PRIVATE_KEY = line?.slice(line.indexOf('=') + 1).trim().replace(/^(['"])(.*)\1$/, '$2');
}
if (!env.AGLIT_REMOTE_WORKER_IDENTITY_PRIVATE_KEY) throw new Error('Existing worker signer unavailable.');
const endpoint = `https://api.cloudflare.com/client/v4/accounts/${env.CLOUDFLARE_ACCOUNT_ID}/cfd_tunnel/${env.MODEL_PROXY_CLOUDFLARE_TUNNEL_ID}/configurations`;
const response = await fetch(endpoint, {
  headers: { Authorization: `Bearer ${env.CLOUDFLARE_API_TOKEN}` }, signal: AbortSignal.timeout(20000),
});
const value = await response.json();
const routes = value.result?.config?.ingress?.filter(route => route.hostname === env.MODEL_PROXY_PUBLIC_HOSTNAME);
if (!response.ok || !value.success || routes?.length !== 1 || !/^http:\/\/127\.0\.0\.1:\d+$/.test(routes[0].service)) {
  throw new Error('Current model tunnel origin is unavailable or ambiguous.');
}
const servingPort = Number(new URL(routes[0].service).port);
const remote = `${env.MODEL_PROXY_MIKE_USER || 'aglit'}@${env.MODEL_PROXY_MIKE_HOST || 'mike.tailnet.ts.net'}`;
const bypassMemoryLimits = process.env.AGLIT_PACKAGE_CD_BYPASS_MEMORY_LIMITS === '1';
if (bypassMemoryLimits) console.warn('[model-proxy deploy] Temporary physical-memory-pressure admission bypass enabled; disk and release proofs remain required.');
const inspect = execFileSync('ssh', ['-o', 'BatchMode=yes', remote, 'python3 - ' + servingPort], {
  encoding: 'utf8', timeout: 30000,
  input: `import glob,hashlib,json,os,plistlib,socket,subprocess,sys
def admit_package_release(home,reference):
 # Free disk space cannot establish RAM headroom on the original physical host.
 # In particular, its guest can be healthy while the host is compressing/swapping.
 if not ${bypassMemoryLimits ? 'True' : 'False'}:
  try:
   pressure=subprocess.check_output(['/usr/sbin/sysctl','-n','kern.memorystatus_vm_pressure_level'],text=True,timeout=5).strip()
  except (OSError,subprocess.SubprocessError):
   raise RuntimeError('Model package staging deferred: native physical-host memory pressure is unavailable.') from None
  if pressure!='1':
   raise RuntimeError('Model package staging deferred: physical-host memory pressure is not normal; drain obsolete services before allocating another release.')
 # Preserve the canonical 10 GB physical-host reserve after staging expansion.
 payload=int(subprocess.check_output(['/usr/bin/du','-sk',os.path.realpath(reference)],text=True,timeout=10).split()[0])*1024
 usage=os.statvfs(home)
 available=usage.f_bavail*usage.f_frsize
 required=max(1_000_000_000,3*payload)+10_000_000_000
 if available<required:
  raise RuntimeError('Model package staging requires %d free physical-host bytes; available %d.'%(required,available))
def current_service_reference(port):
 def loaded():
  rows=subprocess.check_output(['/bin/launchctl','list'],text=True,timeout=5).splitlines()
  return {v[2]:int(v[0]) for row in rows if len(v:=row.split())==3 and v[0].isdigit()}
 active=loaded(); matches=[]
 for path in glob.glob(os.path.expanduser('~/Library/LaunchAgents/ai.aglit.model-proxy*.plist')):
  if os.path.islink(path) or os.stat(path).st_uid!=os.getuid(): continue
  with open(path,'rb') as f: candidate=plistlib.load(f)
  if candidate.get('EnvironmentVariables',{}).get('MODEL_PROXY_PORT')!=port: continue
  label=candidate.get('Label'); pid=active.get(label)
  # Retained rollback/recovery plists can name a port now reused by a new
  # instance. Only its actual loaded native listener can supply live policy.
  if pid is None: continue
  listener=subprocess.run(['/usr/sbin/lsof','-nP','-a','-p',str(pid),'-iTCP:'+port,'-sTCP:LISTEN'],capture_output=True,text=True,timeout=5)
  if listener.returncode==1 and not listener.stdout.strip() and not listener.stderr: continue
  args=candidate.get('ProgramArguments',[])
  if len(args)!=2 or os.path.basename(path)!=label+'.plist': raise RuntimeError('Unknown loaded model reference')
  birth=subprocess.check_output(['/bin/ps','-p',str(pid),'-o','lstart='],text=True,timeout=5).strip()
  executable=subprocess.check_output(['/bin/ps','-p',str(pid),'-o','comm='],text=True,timeout=5).strip()
  if not birth or executable!=args[0] or listener.returncode or listener.stderr or not listener.stdout.strip(): raise RuntimeError('Loaded model reference is not the native tunnel listener')
  if loaded().get(label)!=pid or subprocess.check_output(['/bin/ps','-p',str(pid),'-o','lstart='],text=True,timeout=5).strip()!=birth: raise RuntimeError('Native model reference occurrence changed')
  matches.append((candidate,pid,birth))
 if len(matches)!=1: raise RuntimeError('Current Mike native service configuration is ambiguous')
 return matches[0]
p,reference_pid,reference_birth=current_service_reference(sys.argv[1])
allowed=['MODEL_PROXY_CODEX_HOME','MODEL_PROXY_CODEX_HOMES','MODEL_PROXY_CODEX_ACCOUNT_HOMES_JSON','MODEL_PROXY_CODEX_ACCOUNT_POOLS_JSON','MODEL_PROXY_CODEX_RETRY_AFTER_QUOTA_ROTATION','MODEL_PROXY_CODEX_DISABLE_FAST_PRIORITY_SERVICE_TIER','MODEL_PROXY_CODEX_FORCE_REASONING_EFFORT','MODEL_PROXY_RESPONSES_STATEFUL_REWRITE','MODEL_PROXY_CODEX_RESPONSES_COMPACT_THRESHOLD_TOKENS','MODEL_PROXY_GROK_HOME','MODEL_PROXY_GROK_HOMES']
expected=${JSON.stringify(built)}
directory=p['WorkingDirectory']
same=False
try:
 with open(os.path.join(directory,'release-manifest.json')) as f: manifest=json.load(f)
 same=manifest.get('sourceCommit')==expected['sourceCommit']
 for name,digest in expected['files'].items():
  if name.startswith('shared-native/'): name='node_modules/@aglit-ai/host-setup-shared/dist/native/'+name[len('shared-native/'):]
  with open(os.path.join(directory,name),'rb') as f: same=same and hashlib.sha256(f.read()).hexdigest()==digest
except (OSError,ValueError): same=False
def result(port,http2):
 return {'label':p['Label'],'referencePid':reference_pid,'referenceBirth':reference_birth,'directory':os.path.dirname(directory),'matchesBuild':same,'nodeRuntime':os.path.dirname(os.path.dirname(p['ProgramArguments'][0])),'port':port,'http2':http2,'environment':{k:v for k,v in p['EnvironmentVariables'].items() if k in allowed}}
if same:
 print(json.dumps(result(int(sys.argv[1]),int(p['EnvironmentVariables']['MODEL_PROXY_HTTP2_PORT'])))); sys.exit(0)
admit_package_release(os.path.expanduser('~'),directory)
for port in range(49780,50780,4):
 held=[]
 try:
  for selected in [port,port+2]:
   s=socket.socket(); held.append(s); s.bind(('0.0.0.0',selected))
  print(json.dumps(result(port,port+2))); break
 except OSError: pass
 finally:
  for s in held: s.close()
else: raise RuntimeError('No unused model candidate listeners available')
`,
});
const current = JSON.parse(inspect);
const healthResponse = await fetch(`http://${env.MODEL_PROXY_MIKE_HOST || 'mike.tailnet.ts.net'}:${servingPort}/health`, { signal: AbortSignal.timeout(10000) });
const health = await healthResponse.json();
if (!healthResponse.ok || !health.ok || !health.codexHomePoolSize || health.codexForceReasoningEffort !== null) {
  throw new Error('Current model service policy cannot be preserved by normal promotion.');
}
const release = `package-${source.slice(0, 12)}-${Date.now()}`;
Object.assign(env, current.environment, {
  MODEL_PROXY_SOURCE_COMMIT: source,
  MODEL_PROXY_MIKE_SERVICE_DIR: current.matchesBuild ? current.directory : `/Users/aglit/aglit-model-proxy-${release}`,
  MODEL_PROXY_MIKE_LAUNCHD_LABEL: current.matchesBuild ? current.label : `ai.aglit.model-proxy.${release}`,
  MODEL_PROXY_MIKE_REFERENCE_LAUNCHD_LABEL: current.label,
  MODEL_PROXY_SHARED_NODE_RUNTIME: current.nodeRuntime,
  MODEL_PROXY_PORT: String(current.port), MODEL_PROXY_HTTP2_PORT: String(current.http2),
  MODEL_PROXY_RELEASE_ID: release,
  MODEL_PROXY_EXPECTED_CODEX_HOME_POOL_SIZE: String(health.codexHomePoolSize),
  MODEL_PROXY_EXPECTED_GROK_HOME_POOL_SIZE: String(health.grokHomePoolSize),
});
const deploy = flag => {
  const child = spawnSync(process.execPath, [join(root, 'packages/model-proxy-service/scripts/deploy-mike.mjs'), flag], { cwd: root, env, stdio: 'inherit' });
  if (child.error) throw child.error;
  if (child.status !== 0) throw new Error(`Model package ${flag} failed; preserve the candidate and inspect before retry.`);
};
console.log(JSON.stringify({ source, serverHash, target: remote, previousOrigin: routes[0].service, reference: current.label, candidatePort: current.port, release, alreadyServing: current.matchesBuild }));
if (!current.matchesBuild) deploy('--new-instance-only');
deploy('--promote-existing');

// Retirement cannot change the successful deployment outcome. Unknown/old servers
// without graceful drain remain held; live direct clients are never force-killed.
try {
  const routed = await fetch(endpoint, { headers: { Authorization: `Bearer ${env.CLOUDFLARE_API_TOKEN}` }, signal: AbortSignal.timeout(10000) });
  const latest = await routed.json();
  const origins = latest.result?.config?.ingress?.filter(route => route.hostname === env.MODEL_PROXY_PUBLIC_HOSTNAME);
  if (!routed.ok || !latest.success || origins?.length !== 1 || origins[0].service !== `http://127.0.0.1:${current.port}`) throw Error('Serving origin changed; retention deferred.');
  const output = execFileSync('ssh', ['-o', 'BatchMode=yes', remote, 'python3 -'], {
    encoding: 'utf8', timeout: 45000,
    input: `import glob,hashlib,json,os,plistlib,re,shlex,shutil,stat,subprocess,time
home=os.path.expanduser('~')
deadline=time.monotonic()+30
keep=${JSON.stringify([env.MODEL_PROXY_MIKE_SERVICE_DIR, current.directory])}
def run(args):
 if time.monotonic()>=deadline:raise RuntimeError('retention budget exhausted')
 return subprocess.run(args,capture_output=True,text=True,timeout=min(5,deadline-time.monotonic()))
def owned(file):
 s=os.lstat(file)
 if s.st_uid!=os.getuid() or s.st_mode&0o022 or stat.S_ISLNK(s.st_mode): raise RuntimeError('unknown custody')
 return s
def admit_auxiliary_tree(directory,manifest):
 # The normal installer creates these directories even with a shared Node
 # runtime. Admit only their exact generated shape; live response state stays.
 if set(os.listdir(directory))-{'current','releases','uploads','logs','scripts','runtimes','runtime'}: raise RuntimeError('unknown retained content')
 scripts=os.path.join(directory,'scripts')
 if os.path.lexists(scripts):
  owned(scripts)
  if set(os.listdir(scripts))!={'cleanup-install-cache.mjs'}: raise RuntimeError('unknown retained scripts')
  helper=os.path.join(scripts,'cleanup-install-cache.mjs');info=owned(helper)
  if not stat.S_ISREG(info.st_mode) or info.st_nlink!=1 or not 0<info.st_size<=1024*1024: raise RuntimeError('unknown cleanup helper custody')
  expected=manifest.get('cleanupInstallHelperSha256','acf8613de710a84a8eea032d47f844359db01787f6cf9977a91ab8da00c6ea5a')
  if not isinstance(expected,str) or not re.fullmatch(r'[a-f0-9]{64}',expected) or hashlib.sha256(open(helper,'rb').read()).hexdigest()!=expected: raise RuntimeError('cleanup helper changed')
 runtimes=os.path.join(directory,'runtimes')
 if os.path.lexists(runtimes):
  owned(runtimes)
  if os.listdir(runtimes): raise RuntimeError('retained private runtime is not empty')
 runtime=os.path.join(directory,'runtime')
 if os.path.lexists(runtime):
  owned(runtime)
  if set(os.listdir(runtime))-{'responses-transport-cache'}: raise RuntimeError('unknown retained runtime content')
  cache=os.path.join(runtime,'responses-transport-cache')
  if os.path.lexists(cache):
   owned(cache)
   if os.listdir(cache): raise RuntimeError('retained response state is not empty')
def retire(file):
 original=owned(file)
 with open(file,'rb') as f:p=plistlib.load(f)
 label=p.get('Label','')
 suffix=re.fullmatch(r'ai\\.aglit\\.model-proxy\\.(package-[a-f0-9]{12}-[0-9]{13})',label)
 if not suffix:return
 directory=os.path.join(home,'aglit-model-proxy-'+suffix[1])
 if directory in keep:return
 root=owned(directory)
 if p.get('WorkingDirectory')!=directory+'/current':raise RuntimeError('unknown working directory')
 current=os.path.realpath(directory+'/current')
 if not current.startswith(directory+'/releases/'):raise RuntimeError('unknown release selection')
 manifestFile=current+'/release-manifest.json';owned(manifestFile)
 with open(manifestFile) as f:m=json.load(f)
 if m.get('name')!='@aglit-ai/model-proxy-service' or m.get('gracefulDrain') is not True or not m.get('promotedAt'):raise RuntimeError('verified promoted graceful server unavailable')
 server=current+'/src/server.js';owned(server)
 if hashlib.sha256(open(server,'rb').read()).hexdigest()!=m.get('serverSha256'):raise RuntimeError('runtime changed')
 args=p.get('ProgramArguments',[])
 if len(args)!=2 or os.path.realpath(args[1])!=server:raise RuntimeError('unknown executable')
 admit_auxiliary_tree(directory,m)
 domain='gui/'+str(os.getuid())+'/'+label
 live=run(['/bin/launchctl','print',domain]);pid=re.search(r'^\\s*pid = (\\d+)\\s*$',live.stdout,re.M)
 if live.returncode!=0:raise RuntimeError('unknown service state')
 if pid and p.get('KeepAlive')!={'SuccessfulExit':False}:raise RuntimeError('legacy always-restart policy requires verified idle retirement')
 if pid:
  command=run(['/bin/ps','-p',pid[1],'-o','command='])
  if command.returncode or shlex.split(command.stdout.strip())!=args:raise RuntimeError('unknown process')
 # Disable restart before asking this exact owned server to close its listeners
 # and finish HTTP/1 requests and HTTP/2 streams. Never use bootout to stop it.
 if run(['/bin/launchctl','disable',domain]).returncode:raise RuntimeError('disable unavailable')
 if pid and run(['/bin/launchctl','kill','SIGTERM',domain]).returncode:raise RuntimeError('drain unavailable')
 for attempt in range(10):
  live=run(['/bin/launchctl','print',domain])
  if live.returncode:raise RuntimeError('drain observation unavailable')
  if not re.search(r'^\\s*pid = (\\d+)\\s*$',live.stdout,re.M):break
  time.sleep(0.5)
 else:raise RuntimeError('active connections draining; retained')
 if (owned(file).st_ino,owned(directory).st_ino)!=(original.st_ino,root.st_ino):raise RuntimeError('custody changed')
 if run(['/bin/launchctl','bootout',domain]).returncode:raise RuntimeError('unload unavailable')
 refs=run(['/usr/sbin/lsof','-nP','+D',directory])
 if refs.returncode!=1 or refs.stdout.strip() or refs.stderr.strip():raise RuntimeError('native references unavailable or held')
 # Original service homes, credentials, current and previous never enter here.
 if owned(directory).st_ino!=root.st_ino:raise RuntimeError('directory changed')
 admit_auxiliary_tree(directory,m)
 shutil.rmtree(directory)
 if owned(file).st_ino!=original.st_ino:raise RuntimeError('plist changed')
 os.unlink(file)
 print(json.dumps({'retired':label}))
# Mark only this just-verified public origin as promoted. An unpromoted or
# interrupted candidate is uncertain and never enters automatic retirement.
selected=os.path.join(keep[0],'current','release-manifest.json');owned(selected)
with open(selected) as f:selection=json.load(f)
if selection.get('gracefulDrain') is not True:raise RuntimeError('selected runtime cannot prove graceful retirement')
if selection.get('sourceCommit')!=${JSON.stringify(source)}:raise RuntimeError('selected source changed')
selection.setdefault('promotedAt',time.time())
temporary=selected+'.promotion-'+str(os.getpid())
with open(temporary,'x') as f:json.dump(selection,f)
os.replace(temporary,selected)
previous=selection.get('previousLaunchdLabel') or ''
match=re.fullmatch(r'ai\\.aglit\\.model-proxy\\.(package-[a-f0-9]{12}-[0-9]{13})',previous)
if match:keep.append(os.path.join(home,'aglit-model-proxy-'+match[1]))
for file in sorted(glob.glob(home+'/Library/LaunchAgents/ai.aglit.model-proxy.package-*.plist'))[:32]:
 try:retire(file)
 except Exception as error:print(json.dumps({'retained':os.path.basename(file),'reason':str(error)}))
`,
  });
  if (output.trim()) console.log(output.trim());
} catch { console.warn('Model release verified; optional prior-package retirement deferred.'); }
