#!/usr/bin/env python3
# Upload only: never creates edits, assigns tracks, commits, or accepts a release.
import argparse, hashlib, json, os, pathlib, re, stat, time, urllib.request, urllib.error, urllib.parse
CHUNK=8*1024*1024
HOSTS={'androidpublisher.googleapis.com','www.googleapis.com'}
def need(ok,message):
 if not ok: raise RuntimeError(message)
def private(path):
 p=pathlib.Path(path);s=p.lstat()
 need(p.is_absolute() and p.resolve()==p and stat.S_ISREG(s.st_mode) and s.st_uid==os.getuid() and s.st_nlink==1 and not s.st_mode&0o077,'Private original operator evidence required')
 return p.read_bytes()
def save(path,value,first=False):
 p=pathlib.Path(path);data=json.dumps(value).encode();tmp=p.with_name(p.name+'.next')
 if first:
  fd=os.open(p,os.O_WRONLY|os.O_CREAT|os.O_EXCL,0o600)
  with os.fdopen(fd,'wb') as f:f.write(data);f.flush();os.fsync(f.fileno())
 else:
  private(p);fd=os.open(tmp,os.O_WRONLY|os.O_CREAT|os.O_EXCL,0o600)
  with os.fdopen(fd,'wb') as f:f.write(data);f.flush();os.fsync(f.fileno())
  os.replace(tmp,p)
def absent(pid,group=False):
 need(isinstance(pid,int) and pid>1,'Original native owner unavailable')
 try:os.kill(-pid if group else pid,0)
 except ProcessLookupError:return
 raise RuntimeError('Original upload producer or group is still live')
def offset(headers,total,limit):
 value=headers.get('range',headers.get('Range'))
 if value is None:return 0
 m=re.fullmatch(r'bytes=0-([0-9]+)',value)
 need(m is not None,'Invalid resumable acknowledgement')
 n=int(m.group(1))+1;need(0<n<=total and n<=limit,'Resumable acknowledgement exceeds sent bytes')
 return n
def session_url(value,edit_id=None):
 u=urllib.parse.urlsplit(value)
 need(u.scheme=='https' and u.hostname in HOSTS and not u.username and not u.password and u.port in (None,443) and not u.fragment and u.path.startswith(('/upload/androidpublisher/','/resumable/upload/androidpublisher/')),'Unexpected Google upload session origin')
 if edit_id is not None:need(u.path.endswith('/applications/ai.aglit.mobile/edits/'+edit_id+'/bundles'),'Google session belongs to another app or edit')
 return value
class NoRedirect(urllib.request.HTTPRedirectHandler):
 def redirect_request(self,*args,**kwargs):return None
def request(url,token,method='GET',data=None,headers=None,timeout=60):
 u=urllib.parse.urlsplit(url);need(u.scheme=='https' and u.hostname in HOSTS,'Google API origin required')
 req=urllib.request.Request(url,data=data,method=method,headers={'Authorization':'Bearer '+token,**(headers or {})})
 try:
  with urllib.request.build_opener(NoRedirect).open(req,timeout=timeout) as response:return response.status,{k.lower():v for k,v in response.headers.items()},response.read(1024*1024)
 except urllib.error.HTTPError as e:return e.code,{k.lower():v for k,v in e.headers.items()},e.read(1024*1024)
def checked_json(response):
 code,headers,body=response;need(code==200,'Google readback failed with HTTP '+str(code));return json.loads(body)
def main():
 a=argparse.ArgumentParser();a.add_argument('--source-root',required=True);a.add_argument('--failed-operation',required=True);a.add_argument('--operator-env',required=True);a.add_argument('--edit-id',required=True);a.add_argument('--state',required=True);a.add_argument('--apply',action='store_true');a.add_argument('--resume',action='store_true');args=a.parse_args()
 import subprocess
 need(not os.environ.get('AGLIT_PIPELINE_RESOURCE_JOB_ID') and not os.environ.get('AGLIT_PIPELINE_RELEASE_AUTHORIZATION'),'This original CLI recovery cannot replace a pipeline authorization context')
 root=pathlib.Path(args.source_root);home=pathlib.Path.home();release=home/'.aglit-ai/pipelines/release-artifacts'
 need(root.resolve()==root and root.is_dir(),'Original source required')
 def git(*values):return subprocess.check_output(['git','-c','core.fsmonitor=false','-C',str(root),*values],text=True,env={**os.environ,'GIT_OPTIONAL_LOCKS':'0','GIT_NO_LAZY_FETCH':'1'}).strip()
 source=git('rev-parse','HEAD');need(not git('status','--porcelain','--untracked-files=no'),'Original source changed')
 opfile=pathlib.Path(args.failed_operation);opbytes=private(opfile);op=json.loads(opbytes)
 need(opfile.parent.parent==release/'.package-operations' and opfile.name=='operation.json','Original operation path required')
 need(op['sourceRoot']==str(root) and op['source']==source and op['action']=='internal' and op['platform']=='android' and op['state']=='upload-attention' and op['selectedReceiptPublished'] is False,'Original failed internal upload required')
 absent(op['owner']['pid'])
 need(len(op['nativeChildren'])==1,'Original upload child required')
 for child in op['nativeChildren']:
  need(child['isolatedProcessGroup'] is True and child['groupAbsent'] is True and child['exitCode']==1,'Original failed upload must be closed')
  absent(child['pid']);absent(child['pid'],True)
 receiptbytes=private(root/'.deploy-state/mobile-app-android-package.json');receipt=json.loads(receiptbytes)
 previous=private(opfile.parent/'previous-package-receipt.json')
 need(previous==receiptbytes and hashlib.sha256(previous).hexdigest()==op['previousReceiptSha256'],'Original selected package changed')
 artifact=pathlib.Path(receipt['artifact'])
 need(receipt['source']==source and receipt['platform']=='android' and receipt['directory']==str(release/'android/current') and artifact==release/'android/current/app-release.aab','Exact selected Android release required')
 s=artifact.stat();need(artifact.resolve()==artifact and stat.S_ISREG(s.st_mode) and s.st_uid==os.getuid() and s.st_nlink==1 and not s.st_mode&0o022,'Original selected artifact required')
 identity=json.loads(subprocess.check_output(['node','-e',"console.log(JSON.stringify(require(process.argv[1]+'/packages/mobile-app/scripts/android-package-identity.cjs').readAndroidIdentity(process.argv[2])))",str(root),str(artifact)],text=True,timeout=15))
 need(identity['version']==receipt['version'],'Selected native version differs')
 stamp=(s.st_dev,s.st_ino,s.st_size,s.st_mtime_ns,s.st_ctime_ns)
 f=artifact.open('rb');digest=hashlib.file_digest(f,'sha256').hexdigest();need(digest==receipt['sha256'],'Selected AAB hash changed');f.seek(0)
 need(re.fullmatch(r'[0-9]{1,30}',args.edit_id) is not None,'Exact existing edit ID required')
 env=private(args.operator_env).decode();lines=[x for x in env.splitlines() if x.startswith('GOOGLE_PLAY_ACCESS_TOKEN=')];need(len(lines)==1,'Original short-lived Play token required');token=lines[0].split('=',1)[1].strip().strip(chr(34)).strip(chr(39))
 base='https://androidpublisher.googleapis.com/androidpublisher/v3/applications/ai.aglit.mobile/edits/'+args.edit_id
 checked_json(request(base,token));bundles=checked_json(request(base+'/bundles',token)).get('bundles',[])
 matches=[x for x in bundles if x.get('sha256')==digest]
 plan={'kind':'aglit-existing-edit-upload-v1','source':source,'receiptSha256':hashlib.sha256(receiptbytes).hexdigest(),'failedOperation':str(opfile),'failedOperationSha256':hashlib.sha256(opbytes).hexdigest(),'editId':args.edit_id,'artifact':str(artifact),'sha256':digest,'size':s.st_size,'versionCode':int(identity['build'])}
 statepath=pathlib.Path(args.state);need(statepath.is_absolute() and statepath.parent.resolve()==statepath.parent and statepath.parent.stat().st_uid==os.getuid() and not statepath.parent.stat().st_mode&0o022,'Original private state directory required')
 if not args.apply:print(json.dumps({'plan':plan,'existingExactBundles':matches,'mutation':False}));return
 import fcntl
 lease=statepath.with_name(statepath.name+'.lease')
 leasefd=os.open(lease,os.O_RDWR|os.O_CREAT|os.O_NOFOLLOW,0o600)
 ls=os.fstat(leasefd);need(stat.S_ISREG(ls.st_mode) and ls.st_uid==os.getuid() and ls.st_nlink==1 and not ls.st_mode&0o077,'Private upload lease required')
 fcntl.flock(leasefd,fcntl.LOCK_EX|fcntl.LOCK_NB)
 if args.resume:
  state=json.loads(private(statepath));need(state['plan']==plan,'Original resumable upload binding changed')
 else:
  need(not matches,'Exact bundle already exists; read it without reuploading')
  state={'plan':plan,'phase':'initiating','startedAt':time.time()};save(statepath,state,True)
  url='https://androidpublisher.googleapis.com/resumable/upload/androidpublisher/v3/applications/ai.aglit.mobile/edits/'+args.edit_id+'/bundles?uploadType=resumable'
  code,headers,body=request(url,token,'POST',b'{}',{'Content-Type':'application/json','X-Upload-Content-Type':'application/octet-stream','X-Upload-Content-Length':str(s.st_size)},60)
  need(code in (200,201),'Resumable initiation failed with HTTP '+str(code))
  state.update(sessionUrl=session_url(headers.get('location',''),args.edit_id),phase='uploading',acknowledgedBytes=0);save(statepath,state)
 need(state['phase']=='uploading','Upload state is not resumable; inspect provider before further action')
 url=session_url(state['sessionUrl'],args.edit_id);position=state['acknowledgedBytes']
 if args.resume:
  code,headers,body=request(url,token,'PUT',b'',{'Content-Range':'bytes */'+str(s.st_size)},900)
  if code in (200,201):
   bundle=json.loads(body);need(bundle.get('sha256')==digest and bundle.get('versionCode')==plan['versionCode'],'Completed resumed bundle hash differs');state.update(phase='uploaded',bundle=bundle,finishedAt=time.time());save(statepath,state);print(json.dumps({'state':'uploaded','bundle':bundle,'editId':args.edit_id,'tracksChanged':False,'committed':False}));return
  need(code==308,'Resumable status unavailable; HTTP '+str(code));position=offset(headers,s.st_size,s.st_size)
 while position<s.st_size:
  f.seek(position);data=f.read(min(CHUNK,s.st_size-position));end=position+len(data)-1
  need(data,'Retained AAB ended early')
  code,headers,body=request(url,token,'PUT',data,{'Content-Type':'application/octet-stream','Content-Range':'bytes '+str(position)+'-'+str(end)+'/'+str(s.st_size)},900 if end+1==s.st_size else 120)
  now=artifact.stat();need((now.st_dev,now.st_ino,now.st_size,now.st_mtime_ns,now.st_ctime_ns)==stamp and private(root/'.deploy-state/mobile-app-android-package.json')==receiptbytes and git('rev-parse','HEAD')==source,'Original upload binding changed')
  if code in (200,201):
   bundle=json.loads(body);need(end+1==s.st_size and bundle.get('sha256')==digest and bundle.get('versionCode')==plan['versionCode'],'Completed Google bundle differs')
   state.update(phase='uploaded',acknowledgedBytes=s.st_size,bundle=bundle,finishedAt=time.time());save(statepath,state)
   print(json.dumps({'state':'uploaded','bundle':bundle,'editId':args.edit_id,'tracksChanged':False,'committed':False}),flush=True);return
  need(code==308,'Upload interrupted; HTTP '+str(code)+'; inspect this session before resuming')
  acknowledged=offset(headers,s.st_size,end+1);need(acknowledged>position,'Google acknowledged no upload progress')
  position=acknowledged;state.update(acknowledgedBytes=position,updatedAt=time.time());save(statepath,state)
  print(json.dumps({'state':'uploading','acknowledgedBytes':position,'totalBytes':s.st_size}),flush=True)
 raise RuntimeError('Upload reached end without a provider completion receipt')
if __name__=='__main__':
 try:main()
 except Exception as e:print(type(e).__name__+': '+str(e),flush=True);raise SystemExit(1)
