from pathlib import Path
import os,sys,stat,json,hashlib,plistlib,ctypes as C,subprocess,importlib.util,shutil,zipfile,datetime,fnmatch
assert len(sys.argv)==5, 'Usage: export-staging-ios-file-signed.py PREPARED_OUTPUT NATIVE_SIGNER SIGNING_CONFIG EXPECTED_SOURCE';out=Path(sys.argv[1]).resolve();signer_path=Path(sys.argv[2]).resolve();config_file=Path(sys.argv[3]).resolve();expected_source=sys.argv[4];source=out/'source';r=json.loads((out/'staging-client.json').read_text());ready=json.loads((out/'archive-completed.json').read_text());assert r['sourceCommit']==ready['sourceCommit']==expected_source and r['bundleId']=='ai.aglit.mobile.staging'and r['build'].isdigit() and int(r['build'])>0 and r['metroOrigin']is None
bundle=r['bundleId'];archive=out/'AglitStaging.xcarchive';original=archive/'Products/Applications/AglitAI.app';info=plistlib.loads((original/'Info.plist').read_bytes());assert hashlib.sha256((original/info['CFBundleExecutable']).read_bytes()).hexdigest()==ready['binarySha256'];assert hashlib.sha256((original/'main.jsbundle').read_bytes()).hexdigest()==ready['javascriptSha256']
# Validate native provenance before importing signing material or creating an export.
native_inputs=ready.get('nativeInputs');native_manifest_receipt={}
if native_inputs is not None:
 assert isinstance(native_inputs,dict)and set(native_inputs)=={'kind','fingerprint','manifestSha256'}and native_inputs['kind']=='aglit-staging-device-native-inputs-v1'
 f=out/'native-inputs.json';s=f.lstat();assert stat.S_ISREG(s.st_mode)and not f.is_symlink()and s.st_uid==os.getuid()and s.st_size<1024**2
 raw=f.read_bytes();assert hashlib.sha256(raw).hexdigest()==native_inputs['manifestSha256'];manifest=json.loads(raw)
 assert manifest['owner']=='aglit-mobile-release-native-v1'and manifest['fingerprint']==native_inputs['fingerprint']and set(manifest['artifacts'])=={'codex','vitre','proxy'}
 for artifact in manifest['artifacts'].values():
  f=Path(artifact['path']);s=f.lstat();assert stat.S_ISREG(s.st_mode)and not f.is_symlink()and s.st_uid==os.getuid()and s.st_size==artifact['bytes']
  h=hashlib.sha256()
  with f.open('rb')as stream:
   for chunk in iter(lambda:stream.read(1024**2),b''):h.update(chunk)
  assert h.hexdigest()==artifact['sha256']
 native_manifest_receipt={'nativeInputsManifestSha256':native_inputs['manifestSha256']}
else:
 reuse=ready.get('nativeComponentReuse');assert isinstance(reuse,dict)and isinstance(reuse.get('manifestSha256'),str)and len(reuse['manifestSha256'])==64 and all(c in '0123456789abcdef'for c in reuse['manifestSha256'])
 native_manifest_receipt={'nativeDependencyReuseManifest':reuse['manifestSha256']}
private=Path.home()/'.aglit-ai/development/environment-auth-registration/staging';config=json.loads(config_file.read_text());reg=json.loads((private/'ios-registration.json').read_text());assert set(config)=={'version','teamId','certificateSha1','keychain','profiles'}and config['version']==1 and config['teamId']=='JXF6MR68Q8'and config['certificateSha1']=='8E4B9C8251D10AC7CBB9A220AD75FB31924C5329';assert set(config['profiles'])=={bundle,bundle+'.NotificationServiceV2',bundle+'.VoiceLiveActivityV2'}
config['profiles'][bundle+'.NotificationContent']=str(Path.home()/'.aglit-ai/staging/mobile-ios-notification-content.mobileprovision')
from types import SimpleNamespace
m=SimpleNamespace(TEAM='JXF6MR68Q8',CERT=config['certificateSha1'])
secret=Path.home()/'.aglit-ai/deploy/secrets/peak-tide-473203-f4/aglit-ios-distribution-signing-JXF6MR68Q8.json';st=secret.lstat();assert not secret.is_symlink() and st.st_uid==os.getuid() and not(st.st_mode&0o077) and st.st_nlink==1
import base64
record=json.loads(secret.read_text());assert set(record)=={'version','generation','updatedAt','payloadBase64'} and record['version']==1
material=json.loads(base64.b64decode(record['payloadBase64'],validate=True))
export=out/'memory-signed-export';assert not export.exists();export.mkdir(mode=0o700);payload=export/'Payload';payload.mkdir();app=payload/'AglitAI.app';subprocess.run(['/usr/bin/ditto',str(original),str(app)],check=True)
def typed(a,b):
 if type(a)is not type(b):return False
 if isinstance(a,dict):return a.keys()==b.keys()and all(typed(a[k],b[k])for k in a)
 if isinstance(a,list):return len(a)==len(b)and all(typed(x,y)for x,y in zip(a,b))
 return a==b
assert typed(plistlib.loads((app/'GoogleService-Info.plist').read_bytes()),plistlib.loads(Path(reg['googleServicesIosFile']).read_bytes()))
schemes=[s for x in info['CFBundleURLTypes']for s in x.get('CFBundleURLSchemes',[])];assert 'aglit-ai-staging'in schemes
for k in['googleLoginIosClientId','googleToolsIosClientId']:assert 'com.googleusercontent.apps.'+reg[k].split('.apps.googleusercontent.com')[0]in schemes
js=(app/'main.jsbundle').read_bytes()
for k in['googleLoginWebClientId','googleToolsWebClientId','googleLoginIosClientId','googleToolsIosClientId']:assert reg[k].encode()in js
assert b'staging.aglit.ai'in js
state=out/'file-signing-custody.json';audit={'kind':'memory-only-stage-ios-signing-v1','phase':'preflight','pid':os.getpid(),'sourceCommit':r['sourceCommit'],'identityImportedToMemoryOnly':True,'persistentKeychainUsed':False,'credentialValuesLogged':False}
def save():state.write_text(json.dumps(audit,indent=2));state.chmod(0o600)
save();targets=[(bundle+'.NotificationServiceV2',app/'PlugIns/NotificationService.appex','NotificationService'),(bundle+'.NotificationContent',app/'PlugIns/NotificationContent.appex','NotificationContent'),(bundle+'.VoiceLiveActivityV2',app/'PlugIns/VoiceLiveActivity.appex','VoiceLiveActivity'),(bundle,app,'AglitAI')];prepared={}
def admits(v,a):
 if isinstance(v,list):return all(any(admits(x,y)for y in(a if isinstance(a,list)else[a]))for x in v)
 if isinstance(v,str)and isinstance(a,str):return fnmatch.fnmatchcase(v,a)
 return type(v)is type(a)and v==a
for b,p,name in targets:
 i=plistlib.loads((p/'Info.plist').read_bytes());assert i['CFBundleIdentifier']==b and str(i['CFBundleVersion'])==r['build']and i['CFBundleShortVersionString']==info['CFBundleShortVersionString'];i['AppIdentifierPrefix']=m.TEAM+'.'
 if b==bundle:i['TFInternalTestingOnly']=True
 (p/'Info.plist').write_bytes(plistlib.dumps(i));profile=Path(config['profiles'][b]);st=profile.lstat();assert stat.S_ISREG(st.st_mode)and not profile.is_symlink()and st.st_uid==os.getuid();data=plistlib.loads(subprocess.check_output(['/usr/bin/security','cms','-D','-i',str(profile)],stderr=subprocess.DEVNULL));allowed=data['Entitlements'];assert data['TeamIdentifier']==[m.TEAM]and data['ExpirationDate']>datetime.datetime.now()and not data.get('ProvisionedDevices')and not data.get('ProvisionsAllDevices');assert m.CERT in[hashlib.sha1(c).hexdigest().upper()for c in data['DeveloperCertificates']];assert allowed['application-identifier']==m.TEAM+'.'+b and allowed['get-task-allow']is False and allowed['beta-reports-active']is True
 raw=(source/'packages/mobile-app/ios'/name/(name+'.entitlements')).read_text().replace('$(AppIdentifierPrefix)',m.TEAM+'.').replace('$(APS_ENVIRONMENT)','production');ent=plistlib.loads(raw.encode());ent.update({'application-identifier':m.TEAM+'.'+b,'com.apple.developer.team-identifier':m.TEAM,'get-task-allow':False,'beta-reports-active':True});assert ent['com.apple.security.application-groups']==['group.'+bundle+'.shared'];assert all(k in allowed and admits(v,allowed[k])for k,v in ent.items());assert b!=bundle or ent['aps-environment']=='production';f=export/(b+'.signing.plist');f.write_bytes(plistlib.dumps(ent));shutil.copyfile(profile,p/'embedded.mobileprovision');prepared[p]=(f,ent,hashlib.sha256(profile.read_bytes()).hexdigest())
try:
 def sign(target,entitlements=None):
  request={'artifactRoot':str(app),'target':str(target),'material':material,'entitlements':str(entitlements) if entitlements else None,'timestamp':'none','requirements':None,'identifier':None,'flags':[],'deep':False,'force':True}
  result=subprocess.run(['/usr/bin/python3','-I',str(signer_path)],input=json.dumps(request),capture_output=True,text=True,timeout=60)
  try:proof=json.loads(result.stdout)
  except Exception:raise RuntimeError('Native signer failed; credential contents withheld')
  assert result.returncode==0 and proof.get('signed') is True and proof.get('identityImportedToMemoryOnly') is True,proof
 nested=[]
 for root,dirs,files in os.walk(app/'Frameworks',followlinks=False):
  for name in dirs:
   p=Path(root)/name
   if p.suffix=='.framework'and not p.is_symlink():nested.append(p)
  for name in files:
   p=Path(root)/name
   if p.suffix=='.dylib'and not p.is_symlink():nested.append(p)
 nested.sort(key=lambda p:len(p.parts),reverse=True);assert all(p.resolve().is_relative_to(app)for p in nested);audit['phase']='signing-frameworks';save();[sign(p) for p in nested]
 for b,p,name in targets:audit['phase']='signing-'+name;save();sign(p,prepared[p][0])
 subprocess.run(['/usr/bin/codesign','--verify','--deep','--strict',str(app)],check=True)
 for b,p,name in targets:
  actual=plistlib.loads(subprocess.check_output(['/usr/bin/codesign','--display','--entitlements',':-',str(p)],stderr=subprocess.DEVNULL));assert typed(actual,prepared[p][1]);assert hashlib.sha256((p/'embedded.mobileprovision').read_bytes()).hexdigest()==prepared[p][2]
 for p in nested+[t[1]for t in targets]:
  prefix=export/(p.name+'.public-certificate-');subprocess.run(['/usr/bin/codesign','--display','--extract-certificates='+str(prefix),str(p)],check=True,capture_output=True);assert hashlib.sha1(Path(str(prefix)+'0').read_bytes()).hexdigest().upper()==m.CERT
 ipa=export/'AglitAI.ipa';subprocess.run(['/usr/bin/ditto','-c','-k','--keepParent',str(payload),str(ipa)],check=True)
 with zipfile.ZipFile(ipa)as z:
  x=plistlib.loads(z.read('Payload/AglitAI.app/Info.plist'));assert x['CFBundleIdentifier']==bundle and str(x['CFBundleVersion'])==r['build']and x['TFInternalTestingOnly']is True;assert hashlib.sha256(z.read('Payload/AglitAI.app/main.jsbundle')).hexdigest()==ready['javascriptSha256'];assert typed(plistlib.loads(z.read('Payload/AglitAI.app/GoogleService-Info.plist')),plistlib.loads(Path(reg['googleServicesIosFile']).read_bytes()))
 result={'kind':'aglit-staging-ios-build-v1','sourceCommit':r['sourceCommit'],**native_manifest_receipt,'bundleId':bundle,'version':info['CFBundleShortVersionString'],'build':r['build'],'ipa':str(ipa),'sha256':hashlib.sha256(ipa.read_bytes()).hexdigest(),'internalOnly':True,'uploaded':False,'signingImplementation':'apple-security-memory-only-pkcs12','strictSignatureVerified':True,'fullTypedFirebaseEquality':True,'frozenJavascriptSha256':ready['javascriptSha256'],'metroOrigin':None,'appOrigin':'https://staging.aglit.ai'};(out/'staging-build.json').write_text(json.dumps(result,indent=2));audit['phase']='complete';save();print(json.dumps(result))
finally:
 audit['closed']=True;audit['phase']='closed';save()
