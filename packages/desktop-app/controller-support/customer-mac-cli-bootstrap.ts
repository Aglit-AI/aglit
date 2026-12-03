import {shellQuote} from './customer-guest-ssh-options';
import {parseCustomerCliBootstrap,type CustomerCliBootstrap} from '../../host-setup-shared/src/contracts/customer-cli-bootstrap.cjs';
import {inspectCustomerCliBootstrapTree} from '../../host-setup-shared/src/contracts/customer-cli-bootstrap-tree.cjs';
import transport from '../../host-setup-shared/src/contracts/customer-mac-host-transport.json';
import {control} from '../../cli/src/control.cjs';

/** Fixed transport only: no owner adoption, CLI launch or guest account changes. */
export function customerMacHostTransportCommand():string {
  const program=String.raw`import os,sys,json,hashlib,stat,tarfile,subprocess,re
os.umask(0o077)
root=os.path.join(os.path.expanduser('~'),'Library/Application Support/Aglit Customer Guest');uid=os.getuid()
hardware=subprocess.check_output(['/usr/sbin/ioreg','-rd1','-c','IOPlatformExpertDevice'],timeout=10)
assert re.search(rb'"model"\s*=\s*<"VirtualMac[0-9]+,[0-9]+">',hardware),'Original virtual Mac required'
def private(p,directory=False):
 s=os.lstat(p);assert s.st_uid==uid and not(s.st_mode&63) and not stat.S_ISLNK(s.st_mode) and os.path.realpath(p)==p
 assert stat.S_ISDIR(s.st_mode) if directory else stat.S_ISREG(s.st_mode) and s.st_nlink==1
 return s
os.makedirs(root,mode=0o700,exist_ok=True);private(root,True)
profile=os.path.join(root,'profile');os.makedirs(profile,mode=0o700,exist_ok=True);private(profile,True)
t=json.loads(sys.argv[1]);base=os.path.join(root,'host-transport-v1')
os.makedirs(base,mode=0o700,exist_ok=True);private(base,True)
def digest(p):
 h=hashlib.sha256()
 with open(p,'rb') as f:
  for b in iter(lambda:f.read(1048576),b''):h.update(b)
 return h.hexdigest()
node=os.path.join(base,'node')
if os.path.exists(node):
 assert private(node).st_size==t['node']['bytes'] and digest(node)==t['node']['sha256']
else:
 import uuid
 archive=os.path.join(base,'node-download-'+str(uuid.uuid4())+'.tar.gz')
 subprocess.run(['/usr/bin/curl','--fail','--location','--proto','=https','--tlsv1.2','--max-time','300','--output',archive,t['archive']['url']],check=True,stdout=subprocess.DEVNULL,stderr=subprocess.DEVNULL)
 assert private(archive).st_size==t['archive']['bytes'] and digest(archive)==t['archive']['sha256']
 stagedNode=os.path.join(base,'node-'+str(uuid.uuid4()))
 with tarfile.open(archive,'r:gz') as tf:
  member=tf.getmember(t['archive']['member']);assert member.isfile() and member.size==t['node']['bytes']
  with tf.extractfile(member) as src,open(stagedNode,'xb') as out:
   for b in iter(lambda:src.read(1048576),b''):out.write(b)
 os.chmod(stagedNode,0o700);assert private(stagedNode).st_size==t['node']['bytes'] and digest(stagedNode)==t['node']['sha256']
 assert not os.path.lexists(node);os.rename(stagedNode,node)
`;
  return '/usr/bin/python3 -I -c '+shellQuote(program)+' '+shellQuote(JSON.stringify(transport));
}

/** Runs only over the original enrolled guest SSH transport as its normal user. */
export function customerMacCliBootstrapCommand(vmId:string,descriptor:CustomerCliBootstrap):string {
  if(!/^[a-zA-Z0-9][a-zA-Z0-9._-]{0,63}$/.test(vmId))throw Error('Original mini computer required');
  const d=parseCustomerCliBootstrap(descriptor);
  const prepare=String.raw`import os,sys,json,hashlib,stat,zipfile,plistlib,subprocess,time
root=os.path.join(os.path.expanduser('~'),'Library/Application Support/Aglit Customer Guest');uid=os.getuid()
def private(p,directory=False):
 s=os.lstat(p);assert s.st_uid==uid and not(s.st_mode&63) and not stat.S_ISLNK(s.st_mode) and os.path.realpath(p)==p
 assert stat.S_ISDIR(s.st_mode) if directory else stat.S_ISREG(s.st_mode) and s.st_nlink==1
 return s
private(root,True);profile=os.path.join(root,'profile');private(profile,True)
marker=os.path.join(profile,'native-local-owner.json');assert private(marker).st_size<=4096
with open(marker) as f: owner=json.load(f)
assert sorted(owner)==['enrollmentRevision','guestUid','hostBinding','installationId','kind','vmId'] and owner['kind']=='customer-local-guest-owner-v1' and owner['guestUid']==uid and owner['vmId']==sys.argv[1]
d=json.loads(sys.argv[2]);t=json.loads(sys.argv[3]);base=os.path.join(root,'host-transport-v1');private(base,True)
def digest(p):
 h=hashlib.sha256()
 with open(p,'rb') as f:
  for b in iter(lambda:f.read(1048576),b''):h.update(b)
 return h.hexdigest()
node=os.path.join(base,'node');assert private(node).st_size==t['node']['bytes'] and digest(node)==t['node']['sha256']
directory=os.path.join(base,'cli-bootstrap');os.makedirs(directory,mode=0o700,exist_ok=True);private(directory,True)
generation=os.path.join(directory,d['archiveSha256'])
if not os.path.exists(generation):
 archive=os.path.join(root,'incoming-cli-'+d['archiveSha256']+'.zip');assert private(archive).st_size==d['archiveBytes'] and digest(archive)==d['archiveSha256']
 import uuid
 incoming=os.path.join(directory,'incoming-'+str(uuid.uuid4()));os.mkdir(incoming,0o700)
 with zipfile.ZipFile(archive) as z:
  seen=set();total=0
  for e in z.infolist():
   name=e.filename;parts=name.split('/')
   assert name.startswith(('mini-computer-cli/','node_modules/npm/')) and all(p not in ('','.','..') for p in parts) and not any(ord(c)<32 or ord(c)==127 or c in (chr(92),':') for c in name)
   assert name.casefold() not in seen and stat.S_ISREG(e.external_attr>>16);seen.add(name.casefold());total+=e.file_size
   assert len(seen)<=d['fileCount'] and total<=d['expandedBytes']
   target=os.path.join(incoming,*parts);os.makedirs(os.path.dirname(target),mode=0o700,exist_ok=True)
   with z.open(e) as src,open(target,'xb') as out:
    for b in iter(lambda:src.read(1048576),b''):out.write(b)
   os.chmod(target,0o600)
  assert len(seen)==d['fileCount'] and total==d['expandedBytes']
 # Verify every byte before any copied JavaScript executes.
 proof=subprocess.check_output([node,'-e',sys.argv[4],incoming],text=True);assert json.loads(proof)=={k:d[k] for k in ('treeSha256','fileCount','expandedBytes')}
 import shutil
 shutil.copyfile(node,os.path.join(incoming,'node'));os.chmod(os.path.join(incoming,'node'),0o700)
 os.rename(incoming,generation)
else: private(generation,True)
assert private(os.path.join(generation,'node')).st_size==t['node']['bytes'] and digest(os.path.join(generation,'node'))==t['node']['sha256']
import subprocess
proof=json.loads(subprocess.check_output([node,'-e',sys.argv[4],generation],text=True));assert proof=={k:d[k] for k in ('treeSha256','fileCount','expandedBytes')}
label='ai.aglit.mini-computer-cli.'+sys.argv[1]
plist=os.path.join(root,'cli-runtime.plist')
def launchSpec(g):
 return {'Label':label,'ProgramArguments':[os.path.join(g,'node'),os.path.join(g,'mini-computer-cli/bin/aglit-mini-computer.cjs'),'run','--channel','latest','--json'],'WorkingDirectory':root,'RunAtLoad':True,'StandardOutPath':os.path.join(profile,'cli-bootstrap.log'),'StandardErrorPath':os.path.join(profile,'cli-bootstrap-error.log'),'EnvironmentVariables':{'PATH':'/usr/bin:/bin:/usr/sbin:/sbin'}}
spec=launchSpec(generation)
if os.path.lexists(plist):
 private(plist)
 with open(plist,'rb') as f:existing=plistlib.load(f)
 if existing!=spec:
  # A previous verified keeper delegates to the installed current CLI. Retain
  # its immutable toolkit and active job instead of replacing a running owner.
  args=existing.get('ProgramArguments');assert isinstance(args,list) and len(args)==6
  previous=os.path.dirname(args[0]);sha=os.path.basename(previous)
  assert len(sha)==64 and all(c in '0123456789abcdef' for c in sha) and previous==os.path.join(directory,sha) and existing==launchSpec(previous)
  private(previous,True);oldArchive=os.path.join(root,'incoming-cli-'+sha+'.zip');assert private(oldArchive).st_size<=64*1024**2 and digest(oldArchive)==sha
  records=[];seen=set();total=0
  with zipfile.ZipFile(oldArchive) as z:
   for e in z.infolist():
    name=e.filename;assert name.startswith(('mini-computer-cli/','node_modules/npm/')) and all(p not in ('','.','..') for p in name.split('/')) and not any(ord(c)<32 or ord(c)==127 or c in (chr(92),':') for c in name)
    assert stat.S_ISREG(e.external_attr>>16) and name.casefold() not in seen;seen.add(name.casefold());total+=e.file_size
    assert len(seen)<=15000 and total<=128*1024**2
    with z.open(e) as f:checksum=hashlib.sha256(f.read()).hexdigest()
    records.append({'path':name,'bytes':e.file_size,'sha256':checksum})
  records.sort(key=lambda r:r['path']);expected={'treeSha256':hashlib.sha256(json.dumps(records,separators=(',',':'),ensure_ascii=False).encode()).hexdigest(),'fileCount':len(records),'expandedBytes':total}
  assert private(os.path.join(previous,'node')).st_size==t['node']['bytes'] and digest(os.path.join(previous,'node'))==t['node']['sha256']
  assert json.loads(subprocess.check_output([node,'-e',sys.argv[4],previous],text=True))==expected
  spec=existing
else:
 with open(plist,'xb') as f:plistlib.dump(spec,f)
 os.chmod(plist,0o600)
domain='gui/'+str(uid);loaded=subprocess.run(['/bin/launchctl','print',domain+'/'+label],stdout=subprocess.DEVNULL,stderr=subprocess.DEVNULL).returncode==0
started=int(time.time()*1000)
if not loaded:subprocess.run(['/bin/launchctl','bootstrap',domain,plist],check=True)
subprocess.run(['/bin/launchctl','kickstart',domain+'/'+label],check=True)
print(started)
`;
  const inventory=`process.stdout.write(JSON.stringify((${inspectCustomerCliBootstrapTree.toString()})(process.argv[1])))`;
  const readiness=`const fs=require('node:fs'),path=require('node:path'),net=require('node:net'),crypto=require('node:crypto');const root=path.join(process.env.HOME,'Library/Application Support/Aglit Customer Guest'),profile=path.join(root,'profile');const owner=crypto.createHash('sha256').update(fs.readFileSync(path.join(profile,'native-local-owner.json'))).digest('hex');(async()=>{const deadline=Date.now()+30*60000;while(Date.now()<deadline){try{const status=await (${control.toString()})(path.join(profile,'ipc/sdk-ipc.json'),'status');if(status.running&&status.miniComputerOwnerSha256===owner&&status.bootstrapVersion===1){process.stdout.write('ready');return}}catch{}try{const state=JSON.parse(fs.readFileSync(path.join(root,'cli-bootstrap-state.json'),'utf8'));if(state.ownerSha256===owner&&state.state==='failed'&&Number.isFinite(state.updatedAt)&&state.updatedAt>=Number(process.argv[1]))throw Error('CLI setup failed: '+state.reason)}catch(error){if(error.message.startsWith('CLI setup failed:'))throw error}await new Promise(r=>setTimeout(r,1000))}throw Error('Original CLI Desktop remains pending')})().catch(error=>{process.stderr.write(error.message);process.exitCode=1});`;
  return 'set -eu; umask 077; '+customerMacHostTransportCommand()+'\nstarted="$(/usr/bin/python3 -I -c '+shellQuote(prepare)+' '+[vmId,JSON.stringify(d),JSON.stringify(transport),inventory].map(shellQuote).join(' ')+')"\n'+
    '"$HOME/Library/Application Support/Aglit Customer Guest/host-transport-v1/node" -e '+shellQuote(readiness)+' "$started"';
}

export function customerMacCliBrowserSetupCommand():string {
  const program=`const fs=require('node:fs'),path=require('node:path'),crypto=require('node:crypto');
const profile=path.join(process.env.HOME,'Library/Application Support/Aglit Customer Guest/profile');
const owner=crypto.createHash('sha256').update(fs.readFileSync(path.join(profile,'native-local-owner.json'))).digest('hex');
const request=(action)=>(${control.toString()})(path.join(profile,'ipc/sdk-ipc.json'),action);
(async()=>{
 const status=await request('status');
 if(status.running!==true||status.miniComputerOwnerSha256!==owner||status.bootstrapVersion!==1)throw Error('Original CLI Desktop required');
 await request('browser-setup');
 const deadline=Date.now()+90000;
 do {
  const browser=await request('browser-status');
  if(browser.connected===true&&browser.extensionId==='bbobmchijgohbkajmidhccpdgmdfinno')return;
  await new Promise(resolve=>setTimeout(resolve,2000));
 } while(Date.now()<deadline);
 throw Error('Managed Chrome extension did not connect to its native host');
})().catch(error=>{process.stderr.write(error.message);process.exitCode=1});`;
  return 'set -eu; "$HOME/Library/Application Support/Aglit Customer Guest/host-transport-v1/node" -e '+shellQuote(program);
}

/** Retire only this normal-user CLI keeper; the native Host still owns VM stop. */
export function customerMacCliStopCommand(vmId:string):string {
  if(!/^[a-zA-Z0-9][a-zA-Z0-9._-]{0,63}$/.test(vmId))throw Error('Original mini computer required');
  const program=String.raw`import os,sys,stat,json,plistlib,subprocess,hashlib
root=os.path.join(os.path.expanduser('~'),'Library/Application Support/Aglit Customer Guest');uid=os.getuid();label='ai.aglit.mini-computer-cli.'+sys.argv[1];domain='gui/'+str(uid)
if subprocess.run(['/bin/launchctl','print',domain+'/'+label],stdout=subprocess.DEVNULL,stderr=subprocess.DEVNULL).returncode!=0:sys.exit(0)
def private(p,directory=False):
 s=os.lstat(p);assert os.path.realpath(p)==p and s.st_uid==uid and not(s.st_mode&63) and not stat.S_ISLNK(s.st_mode)
 assert stat.S_ISDIR(s.st_mode) if directory else stat.S_ISREG(s.st_mode) and s.st_nlink==1
private(root,True);profile=os.path.join(root,'profile');private(profile,True);marker=os.path.join(profile,'native-local-owner.json');private(marker)
with open(marker) as f:owner=json.load(f)
assert owner['kind']=='customer-local-guest-owner-v1' and owner['guestUid']==uid and owner['vmId']==sys.argv[1]
plist=os.path.join(root,'cli-runtime.plist');private(plist)
with open(plist,'rb') as f:spec=plistlib.load(f)
args=spec.get('ProgramArguments');assert isinstance(args,list) and len(args)==6
g=os.path.dirname(args[0]);sha=os.path.basename(g);assert len(sha)==64 and all(c in '0123456789abcdef' for c in sha) and g==os.path.join(root,'host-transport-v1/cli-bootstrap',sha)
expected={'Label':label,'ProgramArguments':[os.path.join(g,'node'),os.path.join(g,'mini-computer-cli/bin/aglit-mini-computer.cjs'),'run','--channel','latest','--json'],'WorkingDirectory':root,'RunAtLoad':True,'StandardOutPath':os.path.join(profile,'cli-bootstrap.log'),'StandardErrorPath':os.path.join(profile,'cli-bootstrap-error.log'),'EnvironmentVariables':{'PATH':'/usr/bin:/bin:/usr/sbin:/sbin'}}
assert spec==expected;private(g,True);private(args[0])
with open(args[0],'rb') as f:assert hashlib.sha256(f.read()).hexdigest()==sys.argv[2]
subprocess.run(['/bin/launchctl','bootout',domain+'/'+label],check=True)
`;
  return '/usr/bin/python3 -I -c '+shellQuote(program)+' '+shellQuote(vmId)+' '+shellQuote(transport.node.sha256);
}
