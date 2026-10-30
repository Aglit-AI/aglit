import customerWindowsCodexRelease from './customer-windows-codex-release.json';
import {windowsNativePipeSource} from '../../../../scripts/deploy/windows-native-pipe.cjs';
/** Reviewed official Mac distribution. A mutable vendor URL never grants admission. */
export const customerMacCodexRelease = {
 version: '26.1016.62342',
 archiveKind: 'zip',
 url: 'https://persistent.oaistatic.com/codex-app-prod/ChatGPT-darwin-arm64-26.1016.62342.zip',
 sha256: 'b3e8d80bb5ad4f6234216f81e615dbbf043bd9af3774e9fca8be58ee4d0df317',
 plugin: '26.1016.62342',
 browser: '3b3fdb19a1f4642898e2bf974f8ff98767d453fd4500cf2e89415720b1e36ad4',
 host: 'c9f0e286e04890d6c0fed4a0e5623e4f37b9cba8e774c39963d0d49c20f8bcf8',
 installManifest: 'f46dba950bc8f0fe6502d49914370e37b359829a0933343050a2da7d22e03fab',
 browserClient: '21de226fd4b51f20100a8aa86df0c383c2befc3031f818faabd54d2458fc8965',
 browserService: '4cc91e314d2fcb9ed954436be8467f1ddc9b73a69f5d7001e83ccd283625188d',
} as const;

/** Actual official MSIX: native Store publisher, manifest and public assets verified. */
export {default as customerWindowsCodexRelease} from './customer-windows-codex-release.json';

/** Fixed public-resource program, executed only after enrolled guest/vendor admission.
 * Never receives accounts, configuration files, permission grants or readiness claims.
 * Both platform bootstraps use the same code; no managed deployment helper is run. */
let nativeAssetGuardCount=0;
export const customerNativePublicAssetsSource = (windowsNativePipeSource+String.raw`
let customerNativePublicAssetsStage=0,customerNativePublicAssetsGuard=-1;
function prepareCustomerNativePublicAssets(input) {
 customerNativePublicAssetsStage=1;
 const currentMacRelease = ${JSON.stringify(customerMacCodexRelease)};
 const currentWindowsRelease = ${JSON.stringify(customerWindowsCodexRelease)};
 const fs=require('node:fs'),os=require('node:os'),path=require('node:path'),cp=require('node:child_process'),crypto=require('node:crypto');
 const fail=guard=>{customerNativePublicAssetsGuard=guard;throw Error('Reviewed private guest native assets required')};
 if(!input||Object.keys(input).sort().join(',')!=='profile,resources,vendorVersion'||!['darwin','win32'].includes(process.platform)||
   (process.platform==='darwin'&&process.arch!=='arm64')||(process.platform==='win32'&&process.arch!=='x64'))fail();
 const windows=process.platform==='win32',home=os.userInfo().homedir;
 const same=(a,b)=>windows?a.toLowerCase()===b.toLowerCase():a===b;
 if(!same(path.resolve(home),path.resolve(os.homedir())))fail();
 const run=(exe,args,data)=>{const result=cp.spawnSync(exe,args,{input:data,encoding:'utf8',maxBuffer:1024*1024,windowsHide:true,
  env:windows?{SystemRoot:process.env.SystemRoot,USERPROFILE:home,HOME:home,PATH:path.join(process.env.SystemRoot||'','System32')}:{HOME:home,PATH:'/usr/bin:/bin:/usr/sbin:/sbin'}});
  if(result.error||result.status!==0)fail();return result.stdout.trim()};
 const ps=windows?path.join(process.env.SystemRoot||'','System32/WindowsPowerShell/v1.0/powershell.exe'):undefined;
 if(windows&&(!process.env.SystemRoot||!path.isAbsolute(ps)))fail();
 const powershell=(source,data)=>run(ps,['-NoLogo','-NoProfile','-NonInteractive','-Command',source],JSON.stringify(data));
 const native=windows?JSON.parse(powershell("$ErrorActionPreference='Stop';$c=Get-CimInstance Win32_ComputerSystem;if($c.Model -cne 'VirtualBox' -and !($c.Model -ceq 'Virtual Machine' -and $c.Manufacturer -ceq 'Microsoft Corporation')){throw 'Enrolled guest required'};$p=@(Get-AppxPackage -Name 'OpenAI.Codex');if($p.Count -ne 1 -or $p[0].Status -ne 'Ok' -or $p[0].SignatureKind -ne 'Store' -or $p[0].Publisher -cne 'CN=50BDFD77-8903-4850-9FFE-6E8522F64D5B'){throw 'Verified Store app required'};[pscustomobject]@{profile=(Join-Path ([Environment]::GetFolderPath('LocalApplicationData')) 'Aglit Customer Guest\\profile');resources=(Join-Path $p[0].InstallLocation 'app\\resources');version=$p[0].Version.ToString()}|ConvertTo-Json -Compress",{})):
  {profile:path.join(home,'Library/Application Support/Aglit Customer Guest/profile'),resources:input.resources,version:input.vendorVersion};
 if(!same(input.profile,native.profile)||!same(input.resources,native.resources)||input.vendorVersion!==native.version||!path.isAbsolute(input.resources))fail();
 const profile=native.profile,resources=native.resources,app=path.dirname(path.dirname(resources));
 if(!windows&&!/^VirtualMac[0-9,]+$/.test(run('/usr/sbin/sysctl',['-n','hw.model'])))fail();
 const versions=windows?{'26.1007.9446.0':{plugin:'26.1007.71326',browser:'be80dd92f34c1c912f2061bcedbc366fd422190f80077e90a7b63c873f6ff3f3',host:'b76503e9ff42c84edb09c4ebfdda125c136ff43dc853b7950b4e39e46ca448a3'},[currentWindowsRelease.version]:currentWindowsRelease,'26.1021.3705.0':{plugin:'26.1021.31345',browser:'97f898d95ed976cbf5f724ad9b2b203d93a0d0a5e02b1bc3e57e2cf06e55f811',host:'cbd219b7cb37175143a4a66b4776116b4dd821c25317ee8c4afd8d4c5e07231a',installManifest:'f46dba950bc8f0fe6502d49914370e37b359829a0933343050a2da7d22e03fab',browserClient:'ccde4b71fbbe3b73ba7c9b359110371c233f44fb59e8231efdf1f5bc8c29c852'},'26.1021.2667.0':{plugin:'26.1021.22027',browser:'97f898d95ed976cbf5f724ad9b2b203d93a0d0a5e02b1bc3e57e2cf06e55f811',host:'bd08ccfaa69f0cdad85357bf02afbb9b1bb1a1bb0a358c3cf30167220cdbb59d',installManifest:'f46dba950bc8f0fe6502d49914370e37b359829a0933343050a2da7d22e03fab',browserClient:'ccde4b71fbbe3b73ba7c9b359110371c233f44fb59e8231efdf1f5bc8c29c852'},'26.1016.8622.0':{plugin:'26.1016.62342',browser:currentWindowsRelease.browser,host:'9c9834926f8e4e7a62645374b773d319a3518d7601febae73ba590aa751f4fed',installManifest:currentWindowsRelease.installManifest,browserClient:currentWindowsRelease.browserClient},'26.1016.8120.0':{plugin:'26.1016.61520',browser:currentWindowsRelease.browser,host:'f3c7ebab33884658326004699389c1b770567f0844091801d427d4ac5a6b473c',installManifest:currentWindowsRelease.installManifest,browserClient:currentWindowsRelease.browserClient}}:
  {'26.1007.30912':{plugin:'26.1007.30912',browser:'8c83e93bdca10cdffa9f7af80db7775ddf1d993186dbf4b8b3d32d11e9bd9666',host:'13336650cc08004a974a4478ea90897f16ae19ff9053e2939b06d9b6e7c93772'},
   '26.1007.71326':{plugin:'26.1007.71326',browser:'be80dd92f34c1c912f2061bcedbc366fd422190f80077e90a7b63c873f6ff3f3',host:'cc43d9b512e43965eb70e8cdcf304b48b4c413516e9fc176c3e3f8de22bf827c'},
   '26.1013.40934':{plugin:'26.1013.40934',browser:'44594ea0a8238c09dfb46e28acdd610e5053a05011047e1c78fb98f210195a4e',host:'2296f0eb19652d45cebe67cf26e454eef52031a40b9ed2d21184c761f67f05cd',installManifest:'b606b106974face8c96208a2fecee1d507527dcc3ea81f2a341b6e2acbd829ce',browserClient:'78f5a38ab02f23b68e4650e3bfe9ec2f269c5e004f30a1f59eee927a221a2e2f'},
   '26.1016.51333':{plugin:'26.1016.51333',browser:'3b3fdb19a1f4642898e2bf974f8ff98767d453fd4500cf2e89415720b1e36ad4',host:'96a24a8b0bea4c149104775b2a6c23b3b89224b249d22ee8b1fbfe8350dc9557',installManifest:'f46dba950bc8f0fe6502d49914370e37b359829a0933343050a2da7d22e03fab',browserClient:'21de226fd4b51f20100a8aa86df0c383c2befc3031f818faabd54d2458fc8965'},
   [currentMacRelease.version]:currentMacRelease};
 // Reviewed Store 26.1023.6123.0 public components, observed under the original
 // enrolled guest. An unrecognized byte set still fails closed below.
 if(windows)versions['26.1023.6123.0']={plugin:'26.1023.50603',browser:'0c1cb5b13bbe6ae70cea751740e537885a12d53cd076c864cd9154ef6e86e3bb',host:'e3e1f3bd7400f1f2e2be8cb1c7dfcea50c05ebdb20b38efcf2813f5701c69286',installManifest:'bc31a6d7de43e96042fcce584bfd6bbb5be9a270b2e5034fdc957c1e909322a2',browserClient:'40c6c39d09aac12feb20fdab28d219b02e42c76a59e3cc5d1a814a8cf3976da5'};
 // The signed 6621 update retains the same native code/imports; its .rdata
 // changes only CodeView/debug timestamps. Keep admission on exact bytes.
 // Review: docs/agent-guidance/windows-codex-native-component-review-26.1023.6621.md
 if(windows)versions['26.1023.6621.0']={plugin:'26.1023.51421',browser:'0c1cb5b13bbe6ae70cea751740e537885a12d53cd076c864cd9154ef6e86e3bb',host:'d1ac4ef76e3c1604d69708725d27e77eb845073a31c9f45e25ad84df114b0acc',installManifest:'bc31a6d7de43e96042fcce584bfd6bbb5be9a270b2e5034fdc957c1e909322a2',browserClient:'40c6c39d09aac12feb20fdab28d219b02e42c76a59e3cc5d1a814a8cf3976da5'};
 let reviewed=versions[native.version];
 const verifyVendor=()=>{if(windows){const current=JSON.parse(powershell("$ErrorActionPreference='Stop';$p=@(Get-AppxPackage -Name 'OpenAI.Codex');if($p.Count -ne 1 -or $p[0].Status -ne 'Ok' -or $p[0].SignatureKind -ne 'Store' -or $p[0].Publisher -cne 'CN=50BDFD77-8903-4850-9FFE-6E8522F64D5B'){throw 'Verified Store app required'};[pscustomobject]@{resources=(Join-Path $p[0].InstallLocation 'app\\resources');version=$p[0].Version.ToString()}|ConvertTo-Json -Compress",{}));if(!same(current.resources,resources)||current.version!==native.version)fail();}
  else{run('/usr/bin/codesign',['--verify','--deep','--strict','-R','=identifier "com.openai.codex" and anchor apple generic and certificate leaf[subject.OU] = "2DC432GLL2"',app]);run('/usr/sbin/spctl',['--assess','--type','execute',app]);
   if(run('/usr/libexec/PlistBuddy',['-c','Print :CFBundleShortVersionString',path.join(app,'Contents/Info.plist')])!==native.version)fail();}};
 verifyVendor();
 customerNativePublicAssetsStage=2;
 const uid=process.getuid?.(),privatePaths=new Set(),createdWindowsPaths=new Set(),pendingWindowsPaths=new Set();
 const inspect=(file,directory,privatePath)=>{const st=fs.lstatSync(file);if(st.isSymbolicLink()||!same(fs.realpathSync(file),file)||(directory?!st.isDirectory():!st.isFile()))fail();
  // Store public assets can be hardlinked into the native app cache. Their
  // signature, canonical Store scope and reviewed hashes remain authoritative.
  if(!directory&&((st.nlink!==1&&!(windows&&!privatePath&&file.toLowerCase().startsWith((resources+path.sep).toLowerCase())))||st.size>2*1024*1024*1024))fail();
  if(!windows&&privatePath&&(st.uid!==uid||(st.mode&0o077)))fail();if(privatePath)privatePaths.add(file);return st;};
 inspect(path.dirname(profile),true,true);inspect(profile,true,true);
 const protectWindows=paths=>{if(!windows)return;
  paths=Array.from(new Set([...pendingWindowsPaths,...paths]));if(!paths.length)return;
  const createdPaths=paths.filter(file=>createdWindowsPaths.has(file));
  powershell("$ErrorActionPreference='Stop';$r=[Console]::In.ReadToEnd()|ConvertFrom-Json;if((@($r.PSObject.Properties.Name|Sort-Object)-join ',') -cne 'createdPaths,paths'){throw 'Closed native file protection required'};$sid=[Security.Principal.WindowsIdentity]::GetCurrent().User;foreach($p in $r.paths){$st=Get-Item -LiteralPath $p -Force;$acl=Get-Acl -LiteralPath $p;if($st.Attributes -band [IO.FileAttributes]::ReparsePoint){throw 'Private guest assets required'};foreach($rule in $acl.GetAccessRules($true,$true,[Security.Principal.SecurityIdentifier])){if($rule.AccessControlType -ne 'Allow' -or $rule.IdentityReference.Value -notin @($sid.Value,'S-1-5-18')){throw 'Private guest assets required'}};$owner=$acl.GetOwner([Security.Principal.SecurityIdentifier]).Value;if($owner -cne $sid.Value){if($p -cnotin @($r.createdPaths) -or $owner -cne 'S-1-5-32-544'){throw 'Private guest assets required'};$acl.SetOwner($sid);Set-Acl -LiteralPath $p -AclObject $acl;if((Get-Acl -LiteralPath $p).GetOwner([Security.Principal.SecurityIdentifier]).Value -cne $sid.Value){throw 'Private guest assets required'}}}",{paths,createdPaths});
  for(const file of createdPaths)createdWindowsPaths.delete(file);
  for(const file of paths)pendingWindowsPaths.delete(file);
 };
 protectWindows(Array.from(privatePaths));
 // Read-only equality checks can share one fresh native ACL batch. Nothing
 // deferred here grants authority to mutate files or register executable code.
 const flushWindowsPaths=()=>protectWindows(Array.from(pendingWindowsPaths));
 const freshWindowsDirectory=file=>{if(windows)createdWindowsPaths.add(file);};
 const checkedDirectories=new Set([profile,path.dirname(profile)]);
 const directory=(root,relative)=>{inspect(root,true,true);let target=root;const unchecked=[];
  const flush=()=>{if(unchecked.length)protectWindows(unchecked);unchecked.length=0;};
  for(const segment of relative.split('/')){if(!segment||segment==='.'||segment==='..')fail();target=path.join(target,segment);
   if(!fs.existsSync(target)){flush();flushWindowsPaths();fs.mkdirSync(target,{mode:0o700});freshWindowsDirectory(target);}inspect(target,true,true);
   if(!checkedDirectories.has(target)){if(!createdWindowsPaths.has(target))unchecked.push(target);checkedDirectories.add(target);}}
  flush();return target;};
 const bytes=file=>{const before=inspect(file,false,false);if(before.size>16*1024*1024)fail();const fd=fs.openSync(file,fs.constants.O_RDONLY|fs.constants.O_NOFOLLOW);try{const held=fs.fstatSync(fd);if(held.ino!==before.ino||held.dev!==before.dev||held.size!==before.size)fail();const value=fs.readFileSync(fd),after=fs.fstatSync(fd),current=fs.lstatSync(file);
  if(value.length!==held.size||after.size!==held.size||after.mtimeMs!==held.mtimeMs||after.ctimeMs!==held.ctimeMs||current.ino!==held.ino||current.dev!==held.dev)fail();return value;}finally{fs.closeSync(fd);}};
 const digest=value=>crypto.createHash('sha256').update(value).digest('hex');
 customerNativePublicAssetsStage=3;
 const vendor=path.join(resources,'plugins/openai-bundled'),unified=path.join(vendor,'plugins/unified-computer-use'),chrome=path.join(vendor,'plugins/chrome');
 // The Store can update its shell independently of these reviewed native assets.
 // Admit that registered signed app only when every critical public byte and
 // both plugin versions still match an already reviewed asset set.
 if(windows&&!reviewed){
  const manifests=['unified-computer-use','chrome'].map(name=>JSON.parse(bytes(path.join(vendor,'plugins',name,'.codex-plugin/plugin.json'))));
  reviewed=Object.values(versions).find(candidate=>manifests.every(manifest=>manifest.version===candidate.plugin)&&
   digest(bytes(path.join(modulesForWindows(),'@oai/browser-desktop/scripts/browser-service.mjs')))===candidate.browser&&
   digest(bytes(path.join(chrome,'extension-host/windows/x64/extension-host.exe')))===candidate.host&&
   digest(bytes(path.join(chrome,'scripts/installManifest.mjs'))) === (candidate.installManifest||'ad99f90b9a50203fe656413546f2050982ab88215b0227ebe53120f1d99d03b6')&&
   digest(bytes(path.join(chrome,'scripts/browser-client.mjs'))) === (candidate.browserClient||'ce253a7fdaaac7f1845283be71a57510feda7422e7e7b2194a72eb2b2ba1522e'));
 }
 if(!reviewed)fail();
 function modulesForWindows(){return path.join(resources,'cua_node/bin/node_modules');}
 customerNativePublicAssetsStage=10;
 for(const name of ['unified-computer-use','chrome']){const manifest=JSON.parse(bytes(path.join(vendor,'plugins',name,'.codex-plugin/plugin.json')));if(manifest.name!==name||manifest.version!==reviewed.plugin)fail();}
 const modules=path.join(resources,windows?'cua_node/bin/node_modules':'cua_node/lib/node_modules'),node=path.join(resources,windows?'cua_node/bin/node.exe':'cua_node/bin/node');
 const repl=path.join(resources,windows?'cua_node/bin/node_repl.exe':'cua_node/bin/node_repl'),entry=path.join(modules,'@oai/cua-repl/bin/cua-repl.mjs');
 const sky=path.join(modules,windows?'@oai/sky/bin/windows/codex-computer-use.exe':'@oai/sky/Codex Computer Use.app');
 let cli=path.join(resources,windows?'codex.exe':'codex-cli/CodexCLI.app/Contents/MacOS/codex');if(!windows&&!fs.existsSync(cli))cli=path.join(resources,'codex-cli/bin/codex');
 customerNativePublicAssetsStage=11;
 for(const file of [node,repl,entry,cli])inspect(file,false,false);inspect(sky,!windows,false);
 customerNativePublicAssetsStage=12;
 if(digest(bytes(path.join(modules,'@oai/browser-desktop/scripts/browser-service.mjs')))!==reviewed.browser)fail();
 const hostRelative=windows?'extension-host/windows/x64/extension-host.exe':'extension-host/macos/arm64/ChatGPT for Chrome';
 const expected={'scripts/installManifest.mjs':reviewed.installManifest||'ad99f90b9a50203fe656413546f2050982ab88215b0227ebe53120f1d99d03b6','scripts/browser-client.mjs':reviewed.browserClient||'ce253a7fdaaac7f1845283be71a57510feda7422e7e7b2194a72eb2b2ba1522e',[hostRelative]:reviewed.host,
  ...(reviewed.browserService?{'scripts/browser-service.mjs':reviewed.browserService}:{})};
 customerNativePublicAssetsStage=13;
 for(const [relative,hash] of Object.entries(expected))if(digest(bytes(path.join(chrome,relative)))!==hash)fail();
 if(!windows)run('/usr/bin/codesign',['--verify','--strict','-R','=identifier "extension-host" and anchor apple generic and certificate leaf[subject.OU] = "2DC432GLL2"',path.join(chrome,hostRelative)]);
 // Inventory only the admitted signed public plugin subtree, never the provider home.
 const inventory=(source,privatePath=false)=>{const result=[];let total=0;const walk=(dir,prefix)=>{inspect(dir,true,privatePath);for(const name of fs.readdirSync(dir).sort()){
   if(!name||/[\\/\x00-\x1f]/.test(name)||/^(?:auth\.json|config\.toml|\.env(?:\..*)?|credentials?(?:\.json)?)$/i.test(name))fail();
   const relative=prefix?prefix+'/'+name:name,file=path.join(dir,name),st=fs.lstatSync(file);if(st.isSymbolicLink())fail();
   if(st.isDirectory()){result.push({relative,directory:true});walk(file,relative);}else{const value=bytes(file);if(privatePath)inspect(file,false,true);total+=value.length;result.push({relative,directory:false,value,executable:!windows&&Boolean(st.mode&0o111)});}
   if(result.length>4096||total>128*1024*1024)fail();}};walk(source,'');return result;};
 const equal=(file,value,privatePath=true,executable=false)=>{const st=inspect(file,false,privatePath);if(!windows&&Boolean(st.mode&0o100)!==executable)fail();if(!windows&&!privatePath&&(st.uid!==uid||(st.mode&0o022)))fail();return bytes(file).equals(value);};
 const write=(file,value,privatePath=true,executable=false)=>{if(fs.existsSync(file)){if(windows&&privatePath)pendingWindowsPaths.add(file);if(!equal(file,value,privatePath,executable))fail();return;}flushWindowsPaths();const fd=fs.openSync(file,fs.constants.O_WRONLY|fs.constants.O_CREAT|fs.constants.O_EXCL|fs.constants.O_NOFOLLOW,executable?0o700:0o600);try{fs.writeFileSync(fd,value);fs.fsyncSync(fd);}finally{fs.closeSync(fd);}inspect(file,false,privatePath);if(windows&&privatePath)createdWindowsPaths.add(file);};
 const canonical=value=>JSON.stringify(value,(_,entry)=>entry&&!Array.isArray(entry)&&typeof entry==='object'?Object.fromEntries(Object.entries(entry).sort(([a],[b])=>a.localeCompare(b))):entry);
 // A prior generated path is a locator to reconcile, never executable authority.
 // Derive it without filesystem I/O: the old Store leaf may no longer exist.
 // Full-object equality below still rejects every unknown/custom field.
 const priorWindowsResources=previous=>{
  if(!windows)return [];
  const cli=previous?.mcpServers?.cua_repl?.env?.CODEX_CLI_PATH??previous?.codexCliPath;
  if(typeof cli!=='string'||cli.length>1024)return [];
  const prefix=path.join(path.dirname(app),'OpenAI.Codex_'),suffix=path.join('','_x64__2p2nqsd0c76g0','app','resources','codex.exe');
  if(!cli.startsWith(prefix)||!cli.endsWith(suffix))return [];
  const version=cli.slice(prefix.length,cli.length-suffix.length);
  if(!/^\d+\.\d+\.\d+\.\d+$/.test(version)||version.length>64)return [];
  const resources=path.join(path.dirname(app),'OpenAI.Codex_'+version+'_x64__2p2nqsd0c76g0','app','resources');
  if(path.join(resources,'codex.exe')!==cli)return [];
  return [{version,resources}];
 };
 // Preserve exact old public configuration outside the inventoried plugin tree.
 // Unknown fields are never dropped: callers prove the entire prior object first.
 const replaceGenerated=(file,oldBytes,nextBytes,label)=>{
  const before=inspect(file,false,true);if(!bytes(file).equals(oldBytes))fail();
  const preserved=directory(profile,'native-asset-preserved-configs');
  write(path.join(preserved,label+'-'+digest(oldBytes)+'.json'),oldBytes);protectWindows(Array.from(privatePaths));
  const staged=file+'.aglit-'+crypto.randomUUID();try{write(staged,nextBytes);protectWindows([staged]);const now=inspect(file,false,true);
   if(now.ino!==before.ino||now.dev!==before.dev||now.mtimeMs!==before.mtimeMs||now.ctimeMs!==before.ctimeMs||!bytes(file).equals(oldBytes))fail();
   fs.renameSync(staged,file);privatePaths.delete(staged);privatePaths.add(file);
  }finally{if(fs.existsSync(staged)){flushWindowsPaths();fs.unlinkSync(staged);}}
  if(!equal(file,nextBytes,true))fail();
 };
 const sameGeneratedMcp=(previous,next)=>{
  if(!previous?.mcpServers?.cua_repl?.env||!next?.mcpServers?.cua_repl?.env)return false;
  const normalized=JSON.parse(JSON.stringify(previous));
  for(const key of ['SKY_CUA_NATIVE_PIPE','SKY_CUA_NATIVE_PIPE_DIRECTORY','NODE_REPL_UNTRUSTED_ENV_ALLOWLIST'])normalized.mcpServers.cua_repl.env[key]=next.mcpServers.cua_repl.env[key];
  if(canonical(normalized)===canonical(next))return true;
  return priorWindowsResources(previous).some(prior=>{
   const expected=JSON.parse(JSON.stringify(next)),server=expected.mcpServers.cua_repl,modules=path.join(prior.resources,'cua_node/bin/node_modules'),node=path.join(prior.resources,'cua_node/bin/node.exe');
   server.command=node;server.args=[path.join(modules,'@oai/cua-repl/bin/cua-repl.mjs')];
   Object.assign(server.env,{NODE_REPL_NODE_MODULE_DIRS:modules,NODE_REPL_NODE_PATH:node,NODE_REPL_TRUSTED_CODE_PATHS:root+path.delimiter+modules,
    BROWSER_USE_CODEX_APP_VERSION:prior.version,SKY_CUA_SERVICE_PATH:path.join(modules,'@oai/sky/bin/windows/codex-computer-use.exe'),
    CODEX_CLI_PATH:path.join(prior.resources,'codex.exe'),CUA_REPL_NODE_REPL_PATH:path.join(prior.resources,'cua_node/bin/node_repl.exe')});
   return canonical(normalized)===canonical(expected);
  });
 };
 const installTree=(source,parent,name,rewrite)=>{const leaves=inventory(source);if(rewrite){const leaf=leaves.find(item=>item.relative==='.mcp.json'&&!item.directory);if(!leaf)fail();leaf.value=Buffer.from(JSON.stringify(rewrite(JSON.parse(leaf.value.toString('utf8')))));}
  const destination=path.join(parent,name);if(fs.existsSync(destination)){inspect(destination,true,true);const actual=inventory(destination,true);protectWindows(Array.from(privatePaths));if(actual.length!==leaves.length)fail();for(let index=0;index<leaves.length;index++){const a=actual[index],b=leaves[index];if(a.relative!==b.relative||a.directory!==b.directory)fail();
   if(!a.directory){const file=path.join(destination,a.relative);
    if(windows&&rewrite&&a.relative==='.mcp.json'&&!a.value.equals(b.value)){
     const previous=JSON.parse(a.value.toString('utf8')),next=JSON.parse(b.value.toString('utf8'));
     if(!sameGeneratedMcp(previous,next))fail();
     replaceGenerated(file,a.value,b.value,'mcp');
    }
    if(!equal(file,b.value,true,b.executable))fail();
   }}return destination;}
  flushWindowsPaths();const stage=fs.mkdtempSync(path.join(parent,'.native-assets-'));fs.chmodSync(stage,0o700);freshWindowsDirectory(stage);try{inspect(stage,true,true);for(const leaf of leaves){const target=path.join(stage,leaf.relative);if(leaf.directory)directory(stage,leaf.relative);else{const rel=path.posix.dirname(leaf.relative);if(rel!=='.')directory(stage,rel);write(target,leaf.value,true,leaf.executable);}}
   protectWindows(Array.from(privatePaths));if(fs.existsSync(destination))fail();fs.renameSync(stage,destination);
   // Native ACL checks must follow the same owned files after exclusive staging.
   // Retaining removed staging names would reject every fresh second-tree install.
   for(const collection of [privatePaths,checkedDirectories])for(const file of Array.from(collection))if(file===stage||file.startsWith(stage+path.sep)){collection.delete(file);collection.add(destination+file.slice(stage.length));}
   inspect(destination,true,true);return destination;
  }finally{if(fs.existsSync(stage)){flushWindowsPaths();fs.rmSync(stage,{recursive:true,force:true});}}};
 customerNativePublicAssetsStage=14;
 const root=directory(profile,'codex-home/.codex'),marketParent=directory(root,'.tmp/bundled-marketplaces'),cacheParent=directory(root,'plugins/cache/openai-bundled/unified-computer-use');

 // Store updates replace public plugins. Preserve a reviewed previous tree and
 // install the new tree; provider credentials/configuration live outside it.
 const previousReview=base=>{
  const a=JSON.parse(bytes(path.join(base,'plugins/unified-computer-use/.codex-plugin/plugin.json'))),b=JSON.parse(bytes(path.join(base,'plugins/chrome/.codex-plugin/plugin.json')));
  if(a.name!=='unified-computer-use'||b.name!=='chrome'||a.version!==b.version)fail();
  const previous=Object.values(versions).find(v=>v.plugin===a.version&&digest(bytes(path.join(base,'plugins/chrome/extension-host/windows/x64/extension-host.exe')))===v.host&&digest(bytes(path.join(base,'plugins/chrome/scripts/installManifest.mjs'))) === (v.installManifest||'ad99f90b9a50203fe656413546f2050982ab88215b0227ebe53120f1d99d03b6')&&digest(bytes(path.join(base,'plugins/chrome/scripts/browser-client.mjs'))) === (v.browserClient||'ce253a7fdaaac7f1845283be71a57510feda7422e7e7b2194a72eb2b2ba1522e'));
  if(!previous)fail();return previous;
 };
 customerNativePublicAssetsStage=4;
 const existingMarket=path.join(marketParent,'openai-bundled');
 if(windows&&fs.existsSync(existingMarket)){
  inspect(existingMarket,true,true);const previous=previousReview(existingMarket);
  if(previous.plugin!==reviewed.plugin){
   const held=fs.lstatSync(existingMarket),leaves=inventory(existingMarket,true);protectWindows(Array.from(privatePaths));
   const fingerprint=digest(Buffer.from(JSON.stringify(leaves.map(v=>({relative:v.relative,directory:v.directory,...(!v.directory?{sha256:digest(v.value)}:{})})))));
   const preserved=path.join(marketParent,'openai-bundled-preserved-'+previous.plugin+'-'+fingerprint);
   if(fs.existsSync(preserved))fail();const current=fs.lstatSync(existingMarket);if(current.ino!==held.ino||current.dev!==held.dev||previousReview(existingMarket).plugin!==previous.plugin)fail();
   fs.renameSync(existingMarket,preserved);const moved=fs.lstatSync(preserved);if(moved.ino!==held.ino||moved.dev!==held.dev||!moved.isDirectory()||moved.isSymbolicLink())fail();
   // The verified old public tree is no longer an active runtime input. Keeping
   // its lengthened archive paths in later ACL batches breaks Store upgrades.
   for(const collection of [privatePaths,checkedDirectories])for(const file of Array.from(collection))if(file===existingMarket||file.startsWith(existingMarket+path.sep))collection.delete(file);
  }
 }
 customerNativePublicAssetsStage=5;
 installTree(vendor,marketParent,'openai-bundled');
 customerNativePublicAssetsStage=6;
 const nativePipe=windows?readWindowsNativePipe({resources,pluginVersion:reviewed.plugin}):{};
 installTree(unified,cacheParent,reviewed.plugin,config=>{if(!config||Object.keys(config).join(',')!=='mcpServers'||!config.mcpServers||Object.keys(config.mcpServers).join(',')!=='cua_repl')fail();const server=config.mcpServers.cua_repl;
  server.command=node;server.args=[entry];server.enabled=true;server.env_vars=[];
  server.env={NODE_REPL_NATIVE_PIPE_CONNECT_TIMEOUT_MS:'1000',NODE_REPL_NODE_MODULE_DIRS:modules,NODE_REPL_NODE_PATH:node,NODE_REPL_TRUSTED_CODE_PATHS:root+path.delimiter+modules,CODEX_HOME:root,
   BROWSER_USE_AVAILABLE_BACKENDS:'chrome',BROWSER_USE_TINYSKY_ENABLED:'1',BROWSER_USE_CODEX_APP_BUILD_FLAVOR:'prod',BROWSER_USE_CODEX_APP_VERSION:native.version,
   NODE_REPL_TRUSTED_SERVICES:JSON.stringify({browser:'@oai/browser-desktop/service',sky:'@oai/sky/service'}),SKY_CUA_SERVICE_PATH:sky,CODEX_CLI_PATH:cli,CUA_REPL_NODE_REPL_PATH:repl,CUA_REPL_ENABLED_SURFACES:'browser,computer',...nativePipe};return config;});
 customerNativePublicAssetsStage=7;
 const hostRoot=directory(profile,'native-browser-host/chrome-'+reviewed.plugin);
 for(const relative of Object.keys(expected)){directory(hostRoot,path.posix.dirname(relative));write(path.join(hostRoot,relative),bytes(path.join(chrome,relative)),true,!windows&&relative===hostRelative);}
 const host=path.join(hostRoot,hostRelative),hostConfig={schemaVersion:1,channel:'prod',browserClientPath:path.join(hostRoot,'scripts/browser-client.mjs'),codexCliPath:cli,nodePath:node,nodeReplPath:repl,proxyHost:'127.0.0.1',proxyPort:0};
 const hostConfigPath=path.join(path.dirname(host),'extension-host-config.json'),hostConfigBytes=Buffer.from(JSON.stringify(hostConfig,null,2)+'\n');
 if(windows&&fs.existsSync(hostConfigPath)&&!bytes(hostConfigPath).equals(hostConfigBytes)){
  const oldBytes=bytes(hostConfigPath),previous=JSON.parse(oldBytes.toString('utf8'));
  if(!priorWindowsResources(previous).some(prior=>canonical(previous)===canonical({...hostConfig,
    codexCliPath:path.join(prior.resources,'codex.exe'),nodePath:path.join(prior.resources,'cua_node/bin/node.exe'),nodeReplPath:path.join(prior.resources,'cua_node/bin/node_repl.exe')})))fail();
  replaceGenerated(hostConfigPath,oldBytes,hostConfigBytes,'extension-host-config');
 }else write(hostConfigPath,hostConfigBytes);
 // Register Chrome only; never write browser account/profile/preferences or restart it.
 const manifest={allowed_origins:['chrome-extension://hehggadaopoacecdllhhajmbjkdcmajg/','chrome-extension://odlomjlbamekndcpllcnffbgeohgkmjh/'],description:'ChatGPT browser native messaging host',name:'com.openai.codexextension',path:host,type:'stdio'};
 let manifestPath;
 customerNativePublicAssetsStage=8;
 if(windows){const dir=directory(profile,'native-browser-host/registration');manifestPath=path.join(dir,'com.openai.codexextension.json');
  const target=Buffer.from(JSON.stringify(manifest,null,2)+'\n');
  if(fs.existsSync(manifestPath)&&!bytes(manifestPath).equals(target)){
   inspect(manifestPath,false,true);protectWindows([manifestPath]);const before=fs.lstatSync(manifestPath),oldBytes=bytes(manifestPath),previous=JSON.parse(oldBytes.toString('utf8'));
   const canonical=value=>JSON.stringify(value,(_,entry)=>entry&&!Array.isArray(entry)&&typeof entry==='object'?Object.fromEntries(Object.entries(entry).sort(([a],[b])=>a.localeCompare(b))):entry);
   const old=Object.values(versions).find(v=>previous.path===path.join(profile,'native-browser-host','chrome-'+v.plugin,'extension-host/windows/x64/extension-host.exe'));
   if(!old||canonical(previous)!==canonical({...manifest,path:previous.path}))fail();
   let parent=profile;for(const part of ['native-browser-host','chrome-'+old.plugin,'extension-host','windows','x64']){parent=path.join(parent,part);inspect(parent,true,true);}
   inspect(previous.path,false,true);protectWindows(Array.from(privatePaths));if(digest(bytes(previous.path))!==old.host)fail();
   const staged=manifestPath+'.aglit-'+crypto.randomUUID();try{
    write(staged,target);protectWindows([staged]);const now=fs.lstatSync(manifestPath);
    if(now.ino!==before.ino||now.dev!==before.dev||now.mtimeMs!==before.mtimeMs||now.ctimeMs!==before.ctimeMs||!bytes(manifestPath).equals(oldBytes))fail();
    fs.renameSync(staged,manifestPath);privatePaths.delete(staged);privatePaths.add(manifestPath);
   }finally{if(fs.existsSync(staged)){flushWindowsPaths();fs.unlinkSync(staged);}}
  }else write(manifestPath,target);


  const registration=JSON.parse(powershell("$ErrorActionPreference='Stop';$key='HKCU:\\Software\\Google\\Chrome\\NativeMessagingHosts\\com.openai.codexextension';$value=$null;if(Test-Path -LiteralPath $key){$value=(Get-Item -LiteralPath $key).GetValue('')};[pscustomobject]@{path=$value;official=(Join-Path ([Environment]::GetFolderPath('LocalApplicationData')) 'OpenAI\\extension\\com.openai.codexextension.json')}|ConvertTo-Json -Compress",{}));
  let previousRegistration=registration.path;
  if(previousRegistration!==null&&previousRegistration!==manifestPath){
   if(typeof previousRegistration!=='string'||previousRegistration!==registration.official)fail();
   const before=inspect(previousRegistration,false,false),previousBytes=bytes(previousRegistration),previous=JSON.parse(previousBytes.toString('utf8'));
   const cache=path.join(home,'.codex/plugins/cache/openai-bundled/chrome/latest'),alias=fs.lstatSync(cache),resolved=fs.realpathSync(cache);
   const old=Object.values(versions).find(value=>same(resolved,path.join(path.dirname(cache),value.plugin)));
   const known={allowed_origins:manifest.allowed_origins,name:manifest.name,path:path.join(cache,hostRelative),type:manifest.type,
    ...(Object.hasOwn(previous,'description')?{description:manifest.description}:{})};
   const canonical=value=>JSON.stringify(value,(_,entry)=>entry&&!Array.isArray(entry)&&typeof entry==='object'?Object.fromEntries(Object.entries(entry).sort(([a],[b])=>a.localeCompare(b))):entry);
   if(!old||!alias.isSymbolicLink()||canonical(previous)!==canonical(known))fail();
   let parent=home;for(const part of ['.codex','plugins','cache','openai-bundled','chrome',old.plugin,...path.posix.dirname(hostRelative).split('/')]){parent=path.join(parent,part);inspect(parent,true,false);}
   const oldHost=path.join(resolved,hostRelative);inspect(oldHost,false,false);if(digest(bytes(oldHost))!==old.host)fail();
   const current=inspect(previousRegistration,false,false),now=fs.lstatSync(cache);
   if(current.ino!==before.ino||current.dev!==before.dev||current.mtimeMs!==before.mtimeMs||current.ctimeMs!==before.ctimeMs||!bytes(previousRegistration).equals(previousBytes)||now.ino!==alias.ino||now.ctimeMs!==alias.ctimeMs||!same(fs.realpathSync(cache),resolved))fail();
  }
  flushWindowsPaths();powershell("$ErrorActionPreference='Stop';$r=[Console]::In.ReadToEnd()|ConvertFrom-Json;$key='HKCU:\\Software\\Google\\Chrome\\NativeMessagingHosts\\com.openai.codexextension';$old=$null;if(Test-Path -LiteralPath $key){$old=(Get-Item -LiteralPath $key).GetValue('')};if($old -cne $r.previous){throw 'Existing native Chrome registration preserved'};if($old -cne $r.path){New-Item -Path $key -Force|Out-Null;Set-Item -LiteralPath $key -Value $r.path};if((Get-Item -LiteralPath $key).GetValue('') -cne $r.path){throw 'Native Chrome registration unavailable'}",{path:manifestPath,previous:previousRegistration});
 }else{
  let dir=home;for(const segment of ['Library','Application Support','Google','Chrome','NativeMessagingHosts']){dir=path.join(dir,segment);if(!fs.existsSync(dir))fs.mkdirSync(dir,{mode:0o700});const st=inspect(dir,true,false);if(st.uid!==uid||(st.mode&0o022))fail();}
  manifestPath=path.join(dir,'com.openai.codexextension.json');
  const target=Buffer.from(JSON.stringify(manifest,null,2)+'\n');
  if(fs.existsSync(manifestPath)){
   const before=inspect(manifestPath,false,false),previousBytes=bytes(manifestPath);
   if(before.uid!==uid||(before.mode&0o022))fail();
   if(!previousBytes.equals(target)){
    // The official Codex bootstrap maintains this same extension registration.
    // Reconcile only its exact known cache location, fields and reviewed host
    // bytes; never replace another native host or change its allowed origins.
    const previous=JSON.parse(previousBytes.toString('utf8'));
    const cache=path.join(home,'.codex/plugins/cache/openai-bundled/chrome/latest');
    const known={...manifest,path:path.join(cache,hostRelative)};
    const canonical=value=>JSON.stringify(value,(_,entry)=>entry&&!Array.isArray(entry)&&typeof entry==='object'?Object.fromEntries(Object.entries(entry).sort(([a],[b])=>a.localeCompare(b))):entry);
    if(canonical(previous)!==canonical(known))fail();
    const versioned=path.join(path.dirname(cache),reviewed.plugin),alias=fs.lstatSync(cache);
    if(!alias.isSymbolicLink()||alias.uid!==uid||alias.nlink!==1||fs.realpathSync(cache)!==versioned)fail();
    let parent=home;for(const segment of ['.codex','plugins','cache','openai-bundled','chrome',reviewed.plugin,...path.posix.dirname(hostRelative).split('/')]){
     parent=path.join(parent,segment);const st=inspect(parent,true,false);if(st.uid!==uid||(st.mode&0o022))fail();}
    const nativePath=path.join(versioned,hostRelative),native=inspect(nativePath,false,false);
    if(native.uid!==uid||(native.mode&0o022)||digest(bytes(nativePath))!==reviewed.host)fail();
    const staged=manifestPath+'.aglit-'+crypto.randomUUID();
    try{write(staged,target,false);const current=inspect(manifestPath,false,false);
     if(current.ino!==before.ino||current.dev!==before.dev||current.mtimeMs!==before.mtimeMs||current.ctimeMs!==before.ctimeMs||!bytes(manifestPath).equals(previousBytes)||fs.lstatSync(cache).ino!==alias.ino||fs.lstatSync(cache).ctimeMs!==alias.ctimeMs||fs.realpathSync(cache)!==versioned)fail();
     fs.renameSync(staged,manifestPath);
    }finally{if(fs.existsSync(staged)){flushWindowsPaths();fs.unlinkSync(staged);}}
   }
  }else write(manifestPath,target,false);
 }
 // The reviewed 62342 Mac native host uses the official v2 discovery registry,
 // not the legacy sibling config alone. Other admitted versions retain their
 // reviewed contract; in particular no Windows v2 path is inferred here.
 if(!windows&&native.version===currentMacRelease.version){
  // Official app .vite/build/src-CsH31EEu.js, SHA-256
  // 6a266611954c6f0c72aca09bb13c0c793959a69e8d6330778a7cdef21835a1db:
  // xU/FU/TU/BU/zU write these fields, locations and null-delimited IDs.
  const nativeHostName=manifest.name,extensionIds=manifest.allowed_origins.map(origin=>origin.slice('chrome-extension://'.length,-1));
  const paths={browserClientPath:hostConfig.browserClientPath,browserServicePath:path.join(hostRoot,'scripts/browser-service.mjs'),
   codexCliPath:cli,codexHome:root,extensionHostPath:host,nodePath:node,nodeModuleDirs:[modules],nodeReplPath:repl,resourcesPath:resources};
  for(const [key,value]of Object.entries(paths)){if(key==='nodeModuleDirs'){if(value.length!==1)fail();inspect(value[0],true,false);}
   else{if(typeof value!=='string'||!path.isAbsolute(value))fail();inspect(value,key==='codexHome'||key==='resourcesPath',key==='codexHome'||value.startsWith(hostRoot+path.sep));}}
  const identity=values=>{const hash=crypto.createHash('sha256');for(const value of values){hash.update(value);hash.update('\0');}return hash.digest('hex').slice(0,32);};
  const resource={schemaVersion:2,appServerProtocolVersion:2,appVersion:reviewed.plugin,channel:'prod',cliVersion:reviewed.plugin,
   entryId:'codex-runtime-'+identity([nativeHostName,...extensionIds,'prod',reviewed.plugin,host,cli,root,resources]),
   extensionBuildChannels:['prod'],extensionIds,installId:'codex-install-'+identity([nativeHostName,resources,root]),nativeHostNames:[nativeHostName],
   nativeHostProtocolVersion:2,nativeHostVersion:reviewed.plugin,paths,proxyHost:'127.0.0.1',proxyPort:0,updatedAt:new Date().toISOString()};
  // Presence is optional in the vendor schema. A headless installer must not
  // fabricate a running Codex GUI PID or claim native browser readiness.
  let global=home;for(const segment of ['Library','Application Support','OpenAI','Codex']){
   const parent=inspect(global,true,false);if(parent.uid!==uid||(parent.mode&0o022))fail();
   global=path.join(global,segment);if(!fs.existsSync(global))fs.mkdirSync(global,{mode:0o700});
   const st=inspect(global,true,false);if(st.uid!==uid||(st.mode&0o022))fail();}
  const canonical=value=>JSON.stringify(value,(_,item)=>item&&!Array.isArray(item)&&typeof item==='object'?Object.fromEntries(Object.entries(item).sort(([a],[b])=>a.localeCompare(b))):item);
  const substantive=value=>{const {presence,updatedAt,...rest}=value;return canonical(rest);};
  const registries=[global,root].map(parent=>{
   const file=path.join(parent,'chrome-native-hosts-v2.json');let before,info,entries=[];
   if(fs.existsSync(file)){
    info=inspect(file,false,false);if(info.uid!==uid||(info.mode&0o022)||info.size>1024*1024)fail();before=bytes(file);
    const parsed=JSON.parse(before.toString('utf8'));
    if(!parsed||Object.keys(parsed).sort().join(',')!=='entries,schemaVersion'||parsed.schemaVersion!==2||!Array.isArray(parsed.entries)||parsed.entries.length>128)fail();
    entries=parsed.entries;if(entries.some(entry=>!entry||typeof entry!=='object'||Array.isArray(entry)))fail();
   }
   const matches=entries.filter(entry=>entry.entryId===resource.entryId);
   if(matches.length>1||(matches.length===1&&substantive(matches[0])!==substantive(resource)))fail();
   if(matches.length){const entry=matches[0];if(typeof entry.updatedAt!=='string'||!entry.updatedAt.trim())fail();
    if(entry.presence!==undefined){const presence=entry.presence;
     if(!presence||typeof presence!=='object'||Array.isArray(presence)||Object.keys(presence).sort().join(',')!=='lastSeenAt,pid,startedAt'||
       !Number.isSafeInteger(presence.pid)||presence.pid<=0||['lastSeenAt','startedAt'].some(key=>typeof presence[key]!=='string'||!presence[key].trim()))fail();}}
   else if(entries.length>=128)fail();
   // Preserve every other installation's entry byte-for-value. Never retire a
   // running vendor app or select a browser merely because its ID is present.
   const value=matches.length?before:Buffer.from(JSON.stringify({schemaVersion:2,entries:[...entries,resource]},null,2)+'\n');
   if(value.length>1024*1024)fail();return{file,before,info,value};
  });
  for(const item of registries){
   if(item.before?.equals(item.value))continue;
   const temporary=item.file+'.aglit-'+crypto.randomUUID();
   try{write(temporary,item.value,false);
    if(item.before){const current=inspect(item.file,false,false);if(current.ino!==item.info.ino||current.dev!==item.info.dev||current.uid!==uid||(current.mode&0o022)||current.mtimeMs!==item.info.mtimeMs||current.ctimeMs!==item.info.ctimeMs||!bytes(item.file).equals(item.before))fail();
     fs.renameSync(temporary,item.file);
    }else{fs.linkSync(temporary,item.file);fs.unlinkSync(temporary);}
    const current=inspect(item.file,false,false);if(current.uid!==uid||(current.mode&0o022)||!bytes(item.file).equals(item.value))fail();
   }finally{if(fs.existsSync(temporary))fs.unlinkSync(temporary);}
  }
 }
 customerNativePublicAssetsStage=9;
 protectWindows(Array.from(privatePaths).filter(file=>fs.existsSync(file)));verifyVendor();
 for(const [relative,hash] of Object.entries(expected))if(digest(bytes(path.join(hostRoot,relative)))!==hash)fail();
 if(!JSON.parse(bytes(manifestPath)).allowed_origins.includes('chrome-extension://hehggadaopoacecdllhhajmbjkdcmajg/')||JSON.parse(bytes(manifestPath)).path!==host)fail();
 const configurationSha256=windows?digest(Buffer.from(JSON.stringify([
  digest(bytes(path.join(cacheParent,reviewed.plugin,'.mcp.json'))),digest(bytes(hostConfigPath))]))):undefined;
 return {prepared:true,pluginVersion:reviewed.plugin,credentialFilesCreated:false,nativeRuntimeHandoff:'unverified',
  ...(windows?{configurationSha256}:{})};
}
`).replace(/\bfail\(\)/g,()=> 'fail('+(nativeAssetGuardCount++)+')');
export const customerNativePublicAssetsGuardCount=nativeAssetGuardCount;
