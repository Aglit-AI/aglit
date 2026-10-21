#!/usr/bin/env node
'use strict';
// Archive an existing native public build. Never builds, launches, signs, enrolls,
// qualifies or publishes a guest, and never consumes a managed-device profile.
const fs=require('node:fs'),path=require('node:path'),os=require('node:os'),crypto=require('node:crypto'),vm=require('node:vm');
const {execFileSync}=require('node:child_process'),{createRequire}=require('node:module');
const custody=require('./customer-controller-windows-custody.cjs');
const schema=require('./customer-windows-native-guest-archive-input.schema.json');
const packageSchema=require('./customer-windows-package-guest-archive-input.schema.json');
const {computeBuildIdentity}=require('../../packages/desktop-app/scripts/utils/build-info-fingerprint.js');
const {packageVersion}=require('./package-release-version.cjs');
const {assertManagedWindowsNativeClosure,managedWindowsNativeClosurePaths}=require('./managed-windows-full-bundle.cjs');
const repo=path.resolve(__dirname,'../..'),own=createRequire(path.join(repo,'packages/desktop-app/package.json'));
const MAX_FILE=2147483647,unpacked='resources/app.asar.unpacked/',desktop=unpacked+'dist-electron/desktop-app/';
const need=(value,message='Actual native Windows archive-only guest required')=>{if(!value)throw Error(message);};
const sha=bytes=>crypto.createHash('sha256').update(bytes).digest('hex');
const stamp=s=>[s.dev,s.ino,s.size,s.mtimeMs,s.ctimeMs,s.mode,s.nlink].join(':');
const same=(a,b)=>a.toLowerCase()===b.toLowerCase();
function environment(){const env={SystemRoot:'C:\\Windows',WINDIR:'C:\\Windows',PATH:process.env.PATH};for(const key of ['TEMP','TMP'])if(process.env[key])env[key]=canonical(process.env[key]);return env;}
function canonical(file){need(typeof file==='string'&&file.length<=4096&&/^[A-Za-z]:\\/.test(file)&&!/[\x00-\x1f\x7f]/.test(file)&&same(path.resolve(file),file));return file;}
function command(program,args,options={}){return execFileSync(program,args,{cwd:repo,env:environment(),stdio:['ignore','pipe','pipe'],windowsHide:true,timeout:30000,maxBuffer:1048576,...options});}
function gitAt(directory,args){return command('git',['--no-replace-objects','-C',directory,...args],{env:{...environment(),GIT_CONFIG_GLOBAL:'NUL',GIT_CONFIG_SYSTEM:'NUL',GIT_CONFIG_NOSYSTEM:'1',GIT_NO_REPLACE_OBJECTS:'1',GIT_GRAFT_FILE:'NUL',GIT_NO_LAZY_FETCH:'1',GIT_TERMINAL_PROMPT:'0'},timeout:15000,maxBuffer:33554432});}
function git(args){return gitAt(repo,args);}
function frozen(source){const common=git(['rev-parse','--path-format=absolute','--git-common-dir']).toString().trim();need(path.isAbsolute(common)&&!fs.existsSync(path.join(common,'info','grafts')),'Raw Git history without graft overlays required');need(git(['rev-parse','HEAD']).toString().trim()===source&&!git(['status','--porcelain','--untracked-files=no']).toString().trim(),'Clean frozen native Windows source required');}
// This one measured guest has already completed native compilation and ABI proof.
// Re-admit its unchanged bytes using a reviewed build-only custody correction.
// Every intervening non-guest change is pinned to exact Git blobs; every later
// change must be one of these exact packaging files. Unknown lineage rebuilds.
const preservedGuestSource="b89f15a38ac7f74a274902b8ca8eaccc6134f61c";
const reviewedPackagingBase="d364da77969c5df2a38dd4a26579d3a590b1f959";
const reviewedNonGuestChanges=[{"path":"docs/agent-guidance/development-and-validation.md","sourceBlob":"e7015310c82aac3dcb426a9cea230024e8cfd9c6","reviewedBaseBlob":"99f6749369541491decb8ef07b0bb1d92a9989b8"},{"path":"docs/agent-guidance/package-cd.md","sourceBlob":"eded388f8b374d4e0d23fefde1b916e67109bc7e","reviewedBaseBlob":"1132bb5bf9110decfb68978b3bb26242a11834ba"},{"path":"packages/host-app/package.json","sourceBlob":"37b6a260c55f86673fe2d71acd5b50bdb170f2d3","reviewedBaseBlob":"1c5b71026d71a28307ac878e92b25a3c8c38d7ba"},{"path":"packages/host-app/scripts/managed-package.cjs","sourceBlob":"0ce1dfb0fe285cec54acbd9ce0b946dbff692baa","reviewedBaseBlob":"f00ace3b7fc847c5486a26fe7f1d7d475a1022ef"},{"path":"packages/host-setup-shared/src/contracts/customer-qualification-maintenance.schema.json","sourceBlob":"a8d07f2d974c306a395c6d38339a3bbb58cb8a3e","reviewedBaseBlob":"915c372f5e1bfa97a0b311de15caf75eb919ea12"},{"path":"packages/pipeline-app/src/browser.ts","sourceBlob":"096cd5dbc53eaf1232c91e68a9b6cee7d83748a7","reviewedBaseBlob":"fa8b1660118d79bfdbd0a1b104904ff65bc63ad5"},{"path":"scripts/deploy/build-github-package.cjs","sourceBlob":"273aa67b50c893e6f82e0ffcdb87c767362746c7","reviewedBaseBlob":"97e4e419393217bfe9c7387246cdd222ee3ecc62"},{"path":"scripts/deploy/customer-qualification-maintenance-windows.ps1","sourceBlob":"e4bbbc0c068caa225fd9b39e3212a91df7d7e491","reviewedBaseBlob":"fa6015d387b383f55f8cfab586aefbc0a761f01b"},{"path":"scripts/deploy/pipeline-host-producer.cjs","sourceBlob":"0ae3ce9cae1c748e956644fdd1d6408fc9106f7f","reviewedBaseBlob":"f2fe8aa55023a65ef04786f6f26bdf43fc5b4dc2"}];
const privateOutputToolingPaths=new Set(["scripts/deploy/customer-controller-windows-custody.cjs","scripts/deploy/customer-controller-windows-custody.schema.json","scripts/deploy/package-customer-windows-native-guest-archive.cjs","scripts/deploy/customer-windows-native-guest-archive-input.schema.json","scripts/deploy/README-customer-windows-native-guest.md","scripts/deploy/customer-windows-portable-git.cjs"]);
// These exact build-only tools and data may evolve after a genuine native App
// has finished. Every other Git path, including all runtime/consumer/fleet and
// fingerprint inputs, must remain byte-identical across the complete diff.
const postprocessingToolingPaths=new Set([
 'scripts/deploy/README-asar-closed-inspection.md',
 'scripts/deploy/README-customer-windows-native-guest.md',
 'scripts/deploy/README-public-package-privacy.md',
 'scripts/deploy/README-windows-electron-provenance.md',
 'scripts/deploy/asar-closed-inventory.py',
 'scripts/deploy/package-customer-windows-native-guest-archive.cjs',
 'scripts/deploy/public-anthropic-windows-provenance.json',
 'scripts/deploy/public-electron-windows-provenance.cjs',
 'scripts/deploy/public-electron-windows-provenance.json',
 'scripts/deploy/public_electron_windows_sources.py',
 'scripts/deploy/windows-release-inspector.cjs',
 'scripts/deploy/windows-electron-inspection.schema.json',
 'scripts/deploy/windows_electron_inspection.py',
 'scripts/deploy/public-vendor-provenance-windows.json',
 'scripts/deploy/public-vendor-provenance.json',
 'scripts/deploy/public_vendor_provenance.py',
 'scripts/deploy/public_npm_provenance.py',
 'scripts/deploy/public_codex_windows_provenance.py',
 'scripts/deploy/public-codex-windows-provenance.json',
 'scripts/deploy/public_owned_source_occurrences.py',
 'scripts/deploy/public_api_route_provenance.py',
 'scripts/deploy/public_technical_literal_provenance.py',
 'scripts/deploy/public-technical-literal-provenance.json',
 'scripts/deploy/public-owned-source-occurrences.json',
 'scripts/deploy/scan-github-release.py',
 'scripts/deploy/scan-public-native-guest.py',
]);
function admitPostprocessingTooling(value){
 need(git(['cat-file','-t',value.sourceCommit]).toString().trim()==='commit'&&git(['merge-base',value.sourceCommit,value.toolingSourceCommit]).toString().trim()===value.sourceCommit,'Actual ancestor native guest source required');
 const changes=git(['diff','--no-renames','--name-only','-z',value.sourceCommit,value.toolingSourceCommit]).toString().split(String.fromCharCode(0)).filter(Boolean);
 need(changes.length>0&&changes.length<=postprocessingToolingPaths.size&&changes.every(file=>postprocessingToolingPaths.has(file)),'Only named postprocessing tooling may differ; changed runtime/consumer/native/fleet/fingerprint input requires a normal build');
 for(const file of changes)for(const source of [value.sourceCommit,value.toolingSourceCommit]){
  const row=git(['ls-tree',source,'--',file]).toString().trim();if(!row)continue;
  const entry=row.split(String.fromCharCode(9)),header=entry[0].split(' ');
  need(entry.length===2&&entry[1]===file&&header.length===3&&['100644','100755'].includes(header[0])&&header[1]==='blob'&&/^[a-f0-9]{40}$/.test(header[2]),'Regular tracked postprocessing tools only');
 }
}
function admitToolingContinuity(value){
 if(value.sourceCommit===value.toolingSourceCommit)return;
 if(value.sourceCommit!==preservedGuestSource){admitPostprocessingTooling(value);return;}
 need(value.sourceCommit===preservedGuestSource,'Unknown guest/tooling compatibility requires a normal rebuild');
 need(git(['merge-base',value.sourceCommit,reviewedPackagingBase]).toString().trim()===value.sourceCommit&&git(['merge-base',reviewedPackagingBase,value.toolingSourceCommit]).toString().trim()===reviewedPackagingBase,'Reviewed descendant tooling required');
 const between=git(['diff','--name-only',value.sourceCommit,reviewedPackagingBase]).toString().trim().split('\n').filter(Boolean);
 need(JSON.stringify(between)===JSON.stringify(reviewedNonGuestChanges.map(row=>row.path)),'Exact reviewed non-guest changes required');
 for(const row of reviewedNonGuestChanges)need(git(['rev-parse',value.sourceCommit+':'+row.path]).toString().trim()===row.sourceBlob&&git(['rev-parse',reviewedPackagingBase+':'+row.path]).toString().trim()===row.reviewedBaseBlob,'Reviewed packaging lineage changed');
 const correction=git(['diff','--name-only',reviewedPackagingBase,value.toolingSourceCommit]).toString().trim().split('\n').filter(Boolean);
 need(correction.length>0&&correction.length<=privateOutputToolingPaths.size&&correction.every(file=>privateOutputToolingPaths.has(file)),'Executable, renderer, native, consumer, fleet or extension input changed; normal rebuild required');
}
function parse(value){
 if(value?.kind===packageSchema.properties.kind.const)return parsePackage(value);
 need(value&&typeof value==='object'&&!Array.isArray(value)&&Object.keys(value).sort().join(',')===schema.required.slice().sort().join(','));
 for(const [key,rule]of Object.entries(schema.properties)){const text=value[key];need(typeof text==='string'&&(!rule.const||text===rule.const)&&(!rule.pattern||new RegExp(rule.pattern).test(text))&&(!rule.minLength||text.length>=rule.minLength)&&(!rule.maxLength||text.length<=rule.maxLength));}
 canonical(value.appPath);
 need(/^release\/customer-native-guest-[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}\/win-unpacked$/.test(path.relative(repo,value.appPath).split(path.sep).join('/')));
 return Object.freeze({...value});
}
function parsePackage(value){
 need(value&&typeof value==='object'&&!Array.isArray(value)&&Object.keys(value).sort().join(',')===packageSchema.required.slice().sort().join(','));
 for(const [key,rule]of Object.entries(packageSchema.properties)){const text=value[key];need(typeof text==='string'&&!/[\x00-\x1f\x7f]/.test(text)&&(!rule.const||text===rule.const)&&(!rule.enum||rule.enum.includes(text))&&(!rule.pattern||new RegExp(rule.pattern).test(text))&&(!rule.minLength||text.length>=rule.minLength)&&(!rule.maxLength||text.length<=rule.maxLength));}
 canonical(value.buildReceipt);
 need(path.basename(value.buildReceipt)==='desktop-app-package.json'&&path.basename(path.dirname(value.buildReceipt))==='.deploy-state');
 return Object.freeze({...value});
}
function publicMode(){
 need(process.platform==='win32'&&process.arch==='x64'&&process.env.NODE_ENV==='production'&&process.env.AGLIT_GITHUB_RELEASE==='1'&&process.env.AGLIT_GITHUB_RELEASE_PACKAGE==='desktop-app'&&process.env.AGLIT_GITHUB_WINDOWS_SIGNING_POLICY==='unsigned-user-accepted'&&process.env.AGLIT_FORCE_WIN_SIGN==='0'&&process.env.CSC_IDENTITY_AUTO_DISCOVERY==='false'&&process.env.SKIP_CODE_SIGNING==='1','Explicit unsigned public Windows guest build required');
 const denied=['AGLIT_MANAGED_PLAIN_FILES','AGLIT_DESKTOP_DIST_SOURCE','AGLIT_FAST_PACK','CSC_LINK','WIN_CSC_LINK','CSC_KEY_PASSWORD','WIN_CSC_KEY_PASSWORD','GCP_KMS_KEY_URI','GCP_SIGNING_CERT_PATH','WIN_CERT_SUBJECT','WIN_CERT_SHA1','WIN_CERTIFICATE_SUBJECT','WIN_CERTIFICATE_SHA1','AGLIT_WIN_CERT_SUBJECT','AGLIT_WIN_CERT_SHA1','AGLIT_CUSTOMER_WINDOWS_PUBLISHER_SUBJECT','AGLIT_CUSTOMER_WINDOWS_CERTIFICATE_THUMBPRINT'];
 need(!denied.some(key=>Boolean(process.env[key]))&&(process.env.AGLIT_BUNDLE_RUNTIME_TOOLS||'').trim()!=='0');
}
// Compile only the exact tracked consumer contract. A caller-supplied compiled
// validator cannot broaden paths, file closure or unsigned baseline admission.
function consumer(source){
 const relative='packages/host-setup-shared/src/contracts/customer-windows-guest-baseline-contract.ts';
 const bytes=custody.heldBytes(path.join(repo,relative),65536);need(bytes.equals(git(['show',source+':'+relative])));
 const ts=own('typescript'),result=ts.transpileModule(bytes.toString('utf8'),{fileName:relative,reportDiagnostics:true,compilerOptions:{target:ts.ScriptTarget.ES2022,module:ts.ModuleKind.CommonJS,strict:true}});
 need(!result.diagnostics?.some(row=>row.category===ts.DiagnosticCategory.Error));const exports={};
 const requireCrypto=name=>{need(name==='node:crypto');return crypto;};
 vm.runInNewContext('(function(exports,require){'+result.outputText+'\n})',{}, {timeout:5000})(exports,requireCrypto);
 need(typeof exports.parseCustomerWindowsGuestBaseline==='function'&&typeof exports.windowsBaselineRelativePath==='function'&&typeof exports.windowsBaselineFileBytes==='function');return exports;
}
function inventory(app,contract){
 const directories=[],files=[],seen=new Set();let total=0;
 const visit=(directory,prefix='')=>{
  directories.push(directory);need(directories.length<=20000);const before=fs.lstatSync(directory);need(before.isDirectory()&&!before.isSymbolicLink()&&same(fs.realpathSync(directory),directory));
  for(const entry of fs.readdirSync(directory,{withFileTypes:true}).sort((a,b)=>a.name.localeCompare(b.name))){
   const relative=prefix+entry.name,full=path.join(directory,entry.name);need(contract.windowsBaselineRelativePath(relative)&&!seen.has(relative.toLowerCase()),'Public native file path or case collision rejected');seen.add(relative.toLowerCase());
   const st=fs.lstatSync(full);need(!entry.isSymbolicLink()&&!st.isSymbolicLink()&&same(fs.realpathSync(full),full));
   if(entry.isDirectory()&&st.isDirectory())visit(full,relative+'/');
   else{need(entry.isFile()&&st.isFile()&&st.nlink===1&&contract.windowsBaselineFileBytes(relative,st.size)&&st.size<=MAX_FILE);total+=st.size;need(total<=17179869184&&files.length<20000);files.push({path:relative,full,bytes:st.size});}
  }
  need(stamp(fs.lstatSync(directory))===stamp(before),'Native directory changed during inventory');
 };visit(app);
 for(let at=0;at<directories.length;at+=256)custody.admitWindowsDirectoryBatch(directories.slice(at,at+256),false);
 const output=[];let sid;
 for(const group of [files.filter(row=>row.bytes===0),files.filter(row=>row.bytes>0)])for(let at=0;at<group.length;at+=32){const rows=group.slice(at,at+32),paths=rows.map(row=>row.full),proofs=rows[0].bytes===0?custody.admitWindowsEmptyFiles(app,paths):custody.admitWindowsArtifactFiles(paths);for(const [i,row]of rows.entries()){const proof=proofs[i];sid??=proof.sid;need(proof.sid===sid&&proof.bytes===row.bytes);output.push({path:row.path,bytes:proof.bytes,sha256:proof.sha256});}}
 return output.sort((a,b)=>a.path.localeCompare(b.path));
}
function pe64(file){
 const fd=fs.openSync(file,fs.constants.O_RDONLY|fs.constants.O_NOFOLLOW);try{const before=fs.fstatSync(fd),header=Buffer.alloc(64);need(before.isFile()&&before.nlink===1&&fs.readSync(fd,header,0,64,0)===64&&header.toString('ascii',0,2)==='MZ');const at=header.readUInt32LE(60),pe=Buffer.alloc(26);need(at>=64&&at+26<=before.size&&fs.readSync(fd,pe,0,26,at)===26&&pe.readUInt32LE(0)===0x4550&&pe.readUInt16LE(4)===0x8664&&pe.readUInt16LE(24)===0x20b);need(stamp(fs.fstatSync(fd))===stamp(before)&&stamp(fs.lstatSync(file))===stamp(before));}finally{fs.closeSync(fd);}
}
function buildInfo(app,source,files){
 const info=JSON.parse(custody.heldBytes(path.join(app,desktop,'build-info.json'),1048576)),asarFile=path.join(app,'resources/app.asar'),asar=own('@electron/asar');
 const expectedVersion=packageVersion(repo,'desktop-app',source,process.env.AGLIT_PACKAGE_CD_SOURCE_COMMIT===source);
 need(info.gitCommit===source&&info.dirty===false&&info.version===expectedVersion&&!Object.hasOwn(info,'runtimeReleaseFeedUrl')&&/^[a-f0-9]{64}$/.test(info.fingerprint)&&Array.isArray(info.files)&&info.files.length>0&&info.files.length<50000);
 need(info.fingerprint===computeBuildIdentity(info).fingerprint&&info.buildId===info.fingerprint.slice(0,12));
 const extract=relative=>{need(typeof relative==='string'&&relative.length<=512&&!/[\\:\x00-\x1f\x7f]/.test(relative)&&relative.split('/').every(part=>part&&part!=='.'&&part!=='..'));const native=relative.split('/').join(path.sep),st=asar.statFile(asarFile,native);need(!st.link&&Number.isSafeInteger(st.size)&&st.size>0&&st.size<=134217728);const bytes=asar.extractFile(asarFile,native);need(bytes.length===st.size);return bytes;};
 const pkg=JSON.parse(extract('package.json'));need(pkg.version===info.version&&pkg.name==='@aglit-ai/desktop-app'&&pkg.main==='electron-bootstrap.js');extract(pkg.main);
 const rows=new Map(files.map(row=>[row.path,row])),seen=new Set();
 assertManagedWindowsNativeClosure(app,new Set(rows.keys()));
 for(const row of info.files){need(row&&Object.keys(row).sort().join(',')==='bytes,path,sha256'&&typeof row.path==='string'&&!seen.has(row.path)&&Number.isSafeInteger(row.bytes)&&row.bytes>0&&/^[a-f0-9]{64}$/.test(row.sha256));seen.add(row.path);const bytes=extract('dist-electron/desktop-app/'+row.path),actual=rows.get(desktop+row.path);need(bytes.length===row.bytes&&sha(bytes)===row.sha256&&actual?.bytes===row.bytes&&actual?.sha256===row.sha256,'Actual native compiled runtime differs from build identity');}
 for(const required of ['electron/main.js','electron/runtime-supervisor.js','electron/runtime-generation-supervisor.js','electron/customer-windows-guest-worker.js','electron/customer-gemini-worker.js','native/WindowsInputHelper.exe'])need(seen.has(required));
 const roots=new Set(['index.html','dialog-overlay.html','interactive-learning.html','screen-overlay.html','session-overlay.html','stream-dock.html']);
 const names=asar.listPackage(asarFile).map(name=>name.replace(/^[/\\]+/,'').replace(/\\/g,'/')).filter(name=>name.startsWith('dist/')&&(roots.has(name.slice(5))||/^dist\/assets\/[^/]+\.(?:js|css)$/.test(name))).sort((a,b)=>a.localeCompare(b));
 const ui=names.map(name=>{const bytes=extract(name);return{path:'ui/'+name.slice(5),sha256:sha(bytes),bytes:bytes.length};});
 need(ui.some(row=>row.path==='ui/index.html')&&info.uiBuild&&Object.keys(info.uiBuild).sort().join(',')==='bytes,fileCount,fingerprint'&&info.uiBuild.fingerprint===sha(JSON.stringify(ui.map(row=>[row.path,row.sha256,row.bytes])))&&info.uiBuild.fileCount===ui.length&&info.uiBuild.bytes===ui.reduce((sum,row)=>sum+row.bytes,0),'Actual packaged UI differs from build identity');
 const codex=files.filter(row=>/^resources\/app\.asar\.unpacked\/node_modules\/@openai\/codex(?:-win32-x64)?\/(?:[A-Za-z0-9._-]+\/)*codex\.exe$/.test(row.path));need(codex.length===1);
 for(const name of ['Aglit AI.exe',desktop+'native/WindowsInputHelper.exe',unpacked+'dist-electron/runtime/node.exe',codex[0].path]){need(rows.has(name));pe64(path.join(app,name));}
 // The Codex wrapper and native binary are both needed. Gemini is the compiled
 // customer-gemini-worker above; the generic package excludes its source CLI.
 extract('node_modules/@openai/codex/bin/codex.js');
 const extension=require('./managed-chrome-extension-version.cjs').inspectPackagedExtension({directory:path.join(app,'resources/chrome-extension')});need(extension.sourceCommit===source);
 const registry=path.join(require('./pipeline-package-root.cjs').pipelinePackageRoot(repo),'data/managed-device-registry.json'),registryBytes=custody.heldBytes(registry,1048576),relative=path.relative(repo,registry).split(path.sep).join('/');need(registryBytes.equals(git(['show',source+':'+relative])));
 const expected=require('./customer-guest-public-fleet.cjs').derivePublicFleetExclusions(registryBytes);need(custody.heldBytes(path.join(app,'resources/customer-fleet-public-keys.json'),262144).equals(expected));
 // v2 does not enable Git updates. If this full app carries the optional
 // portable Git payload, admit its actual manifest instead of inventing a feed.
 const gitRoot=path.join(app,unpacked,'dist-electron/runtime/git');if(fs.existsSync(gitRoot)){need(/^[a-f0-9]{64}$/.test(info.runtimeGitManifestSha256));require('../../packages/desktop-app/api/src/services/deploy/portable-runtime-git.cjs').verifyPortableGit(gitRoot,info.runtimeGitManifestSha256,'win32','x64');}
 return{info,codex:codex[0]};
}
function artifactParent(parent,leaf){canonical(parent);const full=path.join(parent,leaf);if(fs.existsSync(full))custody.admitWindowsDirectory(full,false);else custody.createPrivateWindowsChild(parent,full);return full;}
function writeJson(directory,leaf,value){const file=path.join(directory,leaf),bytes=Buffer.from(JSON.stringify(value,null,2)+'\n');custody.writePrivateWindowsFile(file,bytes);need(custody.heldPrivateWindowsBytes(file,4194304).equals(bytes));}
const zipScript=String.raw`
$ProgressPreference='SilentlyContinue';$ErrorActionPreference='Stop'
try{
 [Console]::InputEncoding=[Text.UTF8Encoding]::new($false,$true)
 $r=[Console]::In.ReadToEnd()|ConvertFrom-Json
 if(($r.PSObject.Properties.Name|Sort-Object)-join ',' -cne 'app,archive,files,pid' -or $r.pid -isnot [int] -or $r.pid -lt 2 -or $r.files -isnot [array] -or $r.files.Count -lt 13 -or $r.files.Count -gt 20000){throw 'Closed archive request required'}
 $self=Get-CimInstance Win32_Process -Filter ('ProcessId='+$PID);$parent=Get-CimInstance Win32_Process -Filter ('ProcessId='+$r.pid);$sid=[Security.Principal.WindowsIdentity]::GetCurrent().User.Value
 if(!$parent -or $self.ParentProcessId -ne $r.pid -or (Invoke-CimMethod -InputObject $parent -MethodName GetOwnerSid).Sid -cne $sid){throw 'Original archive producer required'}
 foreach($file in @($r.app,$r.archive)){if($file -isnot [string] -or $file.Length -gt 4096 -or $file -notmatch '^[A-Za-z]:\\' -or [IO.Path]::GetFullPath($file) -ine $file){throw 'Canonical archive path required'}}
 Add-Type -TypeDefinition @'
${custody.windowsPrivateOutputTypeSource()}
'@
 Add-Type -AssemblyName System.IO.Compression
 $protected=[AglitControllerBuildCustody]::OpenPrivateOutput($r.archive,$sid);$output=$protected.Stream
 try{$zip=[IO.Compression.ZipArchive]::new($output,[IO.Compression.ZipArchiveMode]::Create,$true)
  try{foreach($row in $r.files){
   if(($row.PSObject.Properties.Name|Sort-Object)-join ',' -cne 'bytes,path,sha256' -or $row.path -isnot [string] -or $row.path -match '[\\:\x00-\x1f\x7f]' -or $row.path.StartsWith('/') -or ($row.path.Split('/') -contains '..') -or ($row.path.Split('/') -contains '.') -or ($row.path.Split('/') -contains '')){throw 'Exact archive file required'}
   $source=[IO.Path]::Combine($r.app,$row.path.Replace('/','\'))
   $input=[IO.FileStream]::new($source,[IO.FileMode]::Open,[IO.FileAccess]::Read,[IO.FileShare]::Read)
   try{if($input.Length -ne $row.bytes){throw 'Archive input changed'};$hash=[Security.Cryptography.SHA256]::Create();try{$digest=[BitConverter]::ToString($hash.ComputeHash($input)).Replace('-','').ToLowerInvariant()}finally{$hash.Dispose()};if($digest -cne $row.sha256){throw 'Archive input hash changed'};$input.Position=0
    $entry=$zip.CreateEntry($row.path,[IO.Compression.CompressionLevel]::Optimal);$stream=$entry.Open();try{$input.CopyTo($stream,65536)}finally{$stream.Dispose()}
   }finally{$input.Dispose()}
  }}finally{$zip.Dispose()};$output.Flush($true)
 }finally{$protected.Dispose()}
 [Console]::Write('archive-created')
}catch{[Console]::Error.Write('Native Windows archive creation denied');exit 1}
`;
function createArchive(app,archive,files){need(command('C:\\Windows\\System32\\WindowsPowerShell\\v1.0\\powershell.exe',['-NoLogo','-NoProfile','-NonInteractive','-Command',zipScript],{input:JSON.stringify({app,archive,files,pid:process.pid}),stdio:['pipe','pipe','pipe'],timeout:1800000,maxBuffer:4096}).toString()==='archive-created');}
async function packageReleaseArchive(input){
 const value=parsePackage(input);frozen(value.toolingSourceCommit);require('./customer-windows-portable-git.cjs').admitOriginalWindowsBuilder();
 const saved=custody.heldBytes(value.buildReceipt,32768),built=JSON.parse(saved),producer=path.dirname(path.dirname(value.buildReceipt));
 need(built&&Object.keys(built).sort().join(',')==='assets,continuous,directory,platform,source,version,windowsSigningPolicy'&&built.platform==='win'&&['unsigned-user-accepted','unsigned-build-only'].includes(built.windowsSigningPolicy)&&typeof built.continuous==='boolean'&&/^[a-f0-9]{40}$/.test(built.source??''));
 let acceptance;
 try {
 if(built.windowsSigningPolicy==='unsigned-build-only')acceptance=await require('./package-windows-publication-acceptance.cjs').admit({packageName:'desktop-app',sourceRoot:producer,source:built.source,version:built.version,channel:value.channel,buildReceiptPath:value.buildReceipt});
 if(acceptance)need(custody.heldBytes(value.buildReceipt,32768).equals(saved));
 const signingPolicy=acceptance?acceptance.policy:built.windowsSigningPolicy;need(signingPolicy==='unsigned-user-accepted');
 const assertProducer=()=>{
  const common=gitAt(producer,['rev-parse','--path-format=absolute','--git-common-dir']).toString().trim();
  need(path.isAbsolute(common)&&!fs.existsSync(path.join(common,'info/grafts'))&&same(fs.realpathSync(gitAt(producer,['rev-parse','--show-toplevel']).toString().trim()),producer)&&gitAt(producer,['rev-parse','HEAD']).toString().trim()===built.source&&!gitAt(producer,['status','--porcelain','--untracked-files=no']).toString().trim());
 };
 assertProducer();need(git(['merge-base','--is-ancestor',built.source,value.toolingSourceCommit]).length===0);
 need(built.version===packageVersion(producer,'desktop-app',built.source,built.continuous));canonical(built.directory);
 need(/^release\/github-build-[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}\/artifacts$/.test(path.relative(producer,built.directory).split(path.sep).join('/')));
 custody.admitWindowsDirectoryBatch([producer,path.dirname(value.buildReceipt),built.directory],false);
 const release=require('./github-package-release.cjs'),names=release.assetNames(built.version,'win','desktop-app');
 need(Array.isArray(built.assets)&&built.assets.length===names.length&&built.assets.every((row,index)=>row&&Object.keys(row).sort().join(',')==='name,sha256,size'&&row.name===names[index]&&Number.isSafeInteger(row.size)&&row.size>0&&/^[a-f0-9]{64}$/.test(row.sha256??'')));
 const paths=names.map(name=>path.join(built.directory,name)),proofs=custody.admitWindowsArtifactFiles(paths),archive=paths[names.findIndex(name=>name.endsWith('.zip'))];
 const assertArtifacts=()=>{acceptance?.verify();need(JSON.stringify(custody.admitWindowsArtifactFiles(paths))===JSON.stringify(proofs));};
 for(const [index,proof]of proofs.entries())need(proof.bytes===built.assets[index].size&&proof.sha256===built.assets[index].sha256);
 assertArtifacts();
 const gh=route=>JSON.parse(execFileSync('gh',['api',route],{encoding:'utf8',stdio:['ignore','pipe','pipe'],timeout:120000,maxBuffer:4*1024**2}));
 need(['ahead','identical'].includes(gh('repos/Aglit-AI/monorepo/compare/'+value.toolingSourceCommit+'...master').status));
 const repository=release.repository('desktop-app','win',value.channel);need(gh('repos/'+repository).private===false);
 // Reuse the ordinary native privacy, Authenticode and NSIS/ZIP equality gate.
 acceptance?.verify();
 const inspected=release.inspect(built.directory,'desktop-app','win',built.version,built.source,signingPolicy);assertArtifacts();
 need(JSON.stringify(built.assets)===JSON.stringify(inspected.assets.map(({name,size,sha256})=>({name,size,sha256}))));
 const tag=release.releaseTag('desktop-app',built.version),published=gh('repos/'+repository+'/releases/tags/'+tag);need(published.tag_name===tag);
 const publication=release.publication(published,inspected);need(publication.published===true);assertArtifacts();
 const helper='scripts/deploy/inspect-customer-windows-package-guest.py',asarHelper='scripts/deploy/asar-closed-inventory.py';
 for(const relative of [helper,asarHelper])need(custody.heldBytes(path.join(repo,relative),65536).equals(git(['show',value.toolingSourceCommit+':'+relative])));
 acceptance?.verify();
 const actual=JSON.parse(command('python',['-I','-B',path.join(repo,helper),archive],{timeout:1800000,maxBuffer:8*1024**2}));assertArtifacts();
 need(actual&&Object.keys(actual).sort().join(',')==='chrome,files,fleetSha256,git,info,package,peX64,ui'&&Array.isArray(actual.files)&&Array.isArray(actual.peX64)&&Array.isArray(actual.ui));
 const info=actual.info,identity=computeBuildIdentity(info);
 need(info.gitCommit===built.source&&info.version===built.version&&info.dirty===false&&!Object.hasOwn(info,'runtimeReleaseFeedUrl')&&info.fingerprint===identity.fingerprint&&info.buildId===identity.buildId);
 need(actual.package.name==='@aglit-ai/desktop-app'&&actual.package.version===built.version&&actual.package.main==='electron-bootstrap.js');
 const rows=new Map(actual.files.map(row=>[row.path,row])),seen=new Set();
 for(const row of info.files){need(row&&Object.keys(row).sort().join(',')==='bytes,path,sha256'&&typeof row.path==='string'&&!seen.has(row.path)&&Number.isSafeInteger(row.bytes)&&row.bytes>0&&/^[a-f0-9]{64}$/.test(row.sha256));seen.add(row.path);const actualFile=rows.get(desktop+row.path);need(actualFile?.bytes===row.bytes&&actualFile?.sha256===row.sha256);}
 for(const required of ['electron/main.js','electron/runtime-supervisor.js','electron/runtime-generation-supervisor.js','electron/customer-windows-guest-worker.js','electron/customer-gemini-worker.js','native/WindowsInputHelper.exe'])need(seen.has(required));
 const ui=actual.ui.sort((a,b)=>a.path.localeCompare(b.path));
 need(ui.some(row=>row.path==='ui/index.html')&&info.uiBuild&&Object.keys(info.uiBuild).sort().join(',')==='bytes,fileCount,fingerprint'&&info.uiBuild.fingerprint===sha(JSON.stringify(ui.map(row=>[row.path,row.sha256,row.bytes])))&&info.uiBuild.fileCount===ui.length&&info.uiBuild.bytes===ui.reduce((sum,row)=>sum+row.bytes,0));
 const codex=actual.files.filter(row=>/^resources\/app\.asar\.unpacked\/node_modules\/@openai\/codex(?:-win32-x64)?\/(?:[A-Za-z0-9._-]+\/)*codex\.exe$/.test(row.path));need(codex.length===1);
 const pe=new Set(actual.peX64);for(const file of [...managedWindowsNativeClosurePaths(new Set(rows.keys())),codex[0].path])need(pe.has(file));
 const chrome=require('./managed-chrome-extension-version.cjs'),extension=chrome.parsePackagedExtensionReceipt(actual.chrome?.receipt);
 need(extension.sourceCommit===built.source&&extension.extensionTreeOid===gitAt(producer,['rev-parse',built.source+':packages/chrome-extension']).toString().trim()&&gitAt(producer,['rev-parse','--is-shallow-repository']).toString().trim()==='false'&&String(extension.revisionCount)===gitAt(producer,['rev-list','--count',built.source,'--','packages/chrome-extension']).toString().trim()&&actual.chrome.manifest.manifest_version===3&&actual.chrome.manifest.version===extension.version);
 const chromePrefix='resources/chrome-extension/',chromeNames=actual.files.filter(row=>row.path.startsWith(chromePrefix)).map(row=>row.path.slice(chromePrefix.length)).sort();
 need(JSON.stringify(chromeNames)===JSON.stringify([...extension.files.map(row=>row.path),'packaging-receipt.json'].sort()));
 for(const row of extension.files){const file=rows.get(chromePrefix+row.path);need(file?.bytes===row.bytes&&file.sha256===row.sha256);}
 if(actual.git!==null){
  need(actual.git&&Object.keys(actual.git).sort().join(',')==='certificates,manifest,manifestSha256'&&/^[a-f0-9]{64}$/.test(info.runtimeGitManifestSha256??'')&&actual.git.manifestSha256===info.runtimeGitManifestSha256);
  const portable=require('../../packages/desktop-app/api/src/services/deploy/portable-runtime-git.cjs'),manifest=portable.parseManifest(actual.git.manifest),prefix=unpacked+'dist-electron/runtime/git/';
  need(manifest.platform==='win32'&&manifest.arch==='x64');
  const names=actual.files.filter(row=>row.path.startsWith(prefix)).map(row=>row.path.slice(prefix.length)).sort();
  need(JSON.stringify(names)===JSON.stringify([...manifest.files.map(row=>row.path),'portable-git.json'].sort()));
  for(const row of manifest.files){const file=rows.get(prefix+row.path);need(file?.bytes===row.bytes&&file.sha256===row.sha256);}
  const certificates=[...new Set(['ucrt64/etc/ssl/cert.pem',manifest.caPath])].filter(name=>rows.has(prefix+name)).sort();
  need(actual.git.certificates&&Object.keys(actual.git.certificates).sort().join(',')===certificates.join(','));
  for(const name of certificates){const encoded=actual.git.certificates[name];need(typeof encoded==='string'&&encoded.length<=2796204&&/^[A-Za-z0-9+/]*={0,2}$/.test(encoded));const data=Buffer.from(encoded,'base64'),file=rows.get(prefix+name);need(data.toString('base64')===encoded&&data.length===file.bytes&&sha(data)===file.sha256);portable.assertPublicCertificateBundle(data);}
  for(const name of [manifest.gitPath,manifest.execPath+'/git-remote-http.exe',manifest.execPath+'/git-remote-https.exe'])need(pe.has(prefix+name));
 }
 const registry=path.join(require('./pipeline-package-root.cjs').pipelinePackageRoot(producer),'data/managed-device-registry.json'),relative=path.relative(producer,registry).split(path.sep).join('/');
 const registryBytes=custody.heldBytes(registry,1048576);need(registryBytes.equals(gitAt(producer,['show',built.source+':'+relative]))&&sha(require('./customer-guest-public-fleet.cjs').derivePublicFleetExclusions(registryBytes))===actual.fleetSha256);
 const asset=inspected.assets.find(row=>row.name.endsWith('.zip'));
 acceptance?.verify();
 const descriptor={kind:'aglit-customer-windows-native-archive-v2',platform:'win32',arch:'x64',sourceCommit:built.source,version:built.version,url:'https://github.com/'+repository+'/releases/download/'+tag+'/'+asset.name,bytes:asset.size,sha256:asset.sha256,baselineFingerprint:info.fingerprint,launcher:'Aglit AI.exe',supervisor:desktop+'electron/runtime-supervisor.js',codexBinary:codex[0].path,codexSha256:codex[0].sha256,signingPolicy,fastGitUpdates:false,files:actual.files};
 need(Buffer.byteLength(JSON.stringify(descriptor,null,2)+'\n')<=3*1024**2);consumer(value.toolingSourceCommit).parseCustomerWindowsGuestBaseline(descriptor);
 require('../../packages/host-app/scripts/bundled-windows-guest.cjs').admitBundledWindowsGuestArchive(archive,descriptor,directory=>custody.admitWindowsDirectory(directory,false));
 const recheck=()=>{assertArtifacts();need(custody.heldBytes(value.buildReceipt,32768).equals(saved));assertProducer();frozen(value.toolingSourceCommit);require('./customer-windows-portable-git.cjs').admitOriginalWindowsBuilder();};
 recheck();
 const home=canonical(os.userInfo().homedir),central=artifactParent(artifactParent(home,'.aglit-ai'),'purgeable-artifacts'),output=path.join(central,'customer-package-windows-guest-archive-'+value.outputId);need(!fs.existsSync(output));custody.createPrivateWindowsChild(central,output);
 writeJson(output,'inspection-receipt.json',inspected);writeJson(output,'customer-windows-guest-baseline.json',descriptor);
 writeJson(output,'artifact-receipt.json',{kind:'aglit-customer-windows-package-guest-archive-receipt-v1',sourceCommit:built.source,toolingSourceCommit:value.toolingSourceCommit,buildReceipt:value.buildReceipt,buildReceiptSha256:sha(saved),archive,sha256:asset.sha256,bytes:asset.size,baselineFingerprint:info.fingerprint,publicationUrl:publication.url,rebuilt:false,publishedByThisOperation:false,installationVerified:false});
 recheck();custody.admitWindowsDirectory(output,true);return{output,sha256:asset.sha256,bytes:asset.size,baselineFingerprint:info.fingerprint,rebuilt:false,publishedByThisOperation:false};
 } finally { try { acceptance?.verify(); } finally { acceptance?.close(); } }
}
async function packageArchive(input){
 if(input?.kind===packageSchema.properties.kind.const)return packageReleaseArchive(input);
 let stage='public-mode';try{
 publicMode();stage='input';const value=parse(input);stage='source';frozen(value.toolingSourceCommit);admitToolingContinuity(value);stage='native-builder';require('./customer-windows-portable-git.cjs').admitOriginalWindowsBuilder();
 stage='consumer-contract';const contract=consumer(value.sourceCommit);stage='native-tree';const before=inventory(value.appPath,contract);stage='runtime-ui';const admitted=buildInfo(value.appPath,value.sourceCommit,before);
 stage='output';
 const home=canonical(os.userInfo().homedir),state=artifactParent(home,'.aglit-ai'),central=artifactParent(state,'purgeable-artifacts'),output=path.join(central,'customer-native-windows-guest-archive-'+value.outputId);need(!fs.existsSync(output));custody.createPrivateWindowsChild(central,output);
 const archive=path.join(output,path.posix.basename(new URL(value.url).pathname));stage='archive';createArchive(value.appPath,archive,before);
 const proof=custody.admitWindowsArtifactFiles([archive],true)[0];need(proof.bytes>=65536&&proof.bytes<=MAX_FILE);const archiveStamp=stamp(fs.lstatSync(archive));
 const descriptor={kind:'aglit-customer-windows-native-archive-v2',platform:'win32',arch:'x64',sourceCommit:value.sourceCommit,version:admitted.info.version,url:value.url,bytes:proof.bytes,sha256:proof.sha256,baselineFingerprint:admitted.info.fingerprint,launcher:'Aglit AI.exe',supervisor:desktop+'electron/runtime-supervisor.js',codexBinary:admitted.codex.path,codexSha256:admitted.codex.sha256,signingPolicy:value.signingPolicy,fastGitUpdates:false,files:before};
 need(Buffer.byteLength(JSON.stringify(descriptor,null,2)+'\n')<=3*1024**2,'Descriptor exceeds the existing host input budget');
 stage='zip-contract';contract.parseCustomerWindowsGuestBaseline(descriptor);
 require('../../packages/host-app/scripts/bundled-windows-guest.cjs').admitBundledWindowsGuestArchive(archive,descriptor,custody.admitWindowsDirectory);
 stage='privacy';let privacy;
 try{privacy=JSON.parse(require('./windows-release-inspector.cjs').inspectSync('scan-public-native-guest.py',[archive,'win',value.sourceCommit]));}
 catch(error){const failure=require('./windows-release-inspector.cjs').parseInspectionFailure(error?.stderr,'Native guest privacy rejected');if(failure?.diagnostic)process.stderr.write(failure.diagnostic);const category=failure?.category??'inspection-incomplete';writeJson(output,'privacy-rejection.json',{kind:'aglit-native-guest-private-privacy-rejection-v1',category});throw Error('Native Windows archive privacy was not admitted');}
 const privacySchema=require('./public-native-guest-privacy.schema.json');need(privacy&&Object.keys(privacy).sort().join(',')===privacySchema.required.slice().sort().join(',')&&privacy.kind===privacySchema.properties.kind.const&&privacy.platform==='win'&&privacy.sourceCommit===value.sourceCommit&&privacy.archiveBytes===proof.bytes&&privacy.archiveSha256===proof.sha256);
 stage='final-tree';need(JSON.stringify(inventory(value.appPath,contract))===JSON.stringify(before),'Native Windows build tree changed during packaging');const final=buildInfo(value.appPath,value.sourceCommit,before);need(final.info.fingerprint===admitted.info.fingerprint);stage='final-source';frozen(value.toolingSourceCommit);require('./customer-windows-portable-git.cjs').admitOriginalWindowsBuilder();
 stage='final-archive';
 const after=custody.admitWindowsArtifactFiles([archive],true)[0];need(JSON.stringify(after)===JSON.stringify(proof)&&stamp(fs.lstatSync(archive))===archiveStamp,'Native archive changed during privacy admission');
 stage='receipts';writeJson(output,'privacy-receipt.json',privacy);writeJson(output,'customer-windows-guest-baseline.json',descriptor);
 writeJson(output,'artifact-receipt.json',{kind:'aglit-customer-windows-native-guest-archive-receipt-v2',sourceCommit:value.sourceCommit,toolingSourceCommit:value.toolingSourceCommit,appPath:value.appPath,archive,sha256:proof.sha256,bytes:proof.bytes,baselineFingerprint:final.info.fingerprint,treeSha256:sha(JSON.stringify(before)),signingPolicy:value.signingPolicy,published:false,installationVerified:false,configurationVerified:false});
 need(stamp(fs.lstatSync(archive))===archiveStamp);custody.admitWindowsDirectory(output,true);return{output,sha256:proof.sha256,bytes:proof.bytes,baselineFingerprint:final.info.fingerprint,published:false};
 }catch{const error=Error('Native Windows archive-only guest stopped');error.archiveStage=stage;throw error;}
}
module.exports={parse,packageArchive};
if(require.main===module){
 void(async()=>{need(process.argv.length===3);const input=canonical(process.argv[2]);const bytes=custody.heldPrivateWindowsBytes(input,16384),value=parse(JSON.parse(bytes));if(value.kind!==packageSchema.properties.kind.const)publicMode();const result=await packageArchive(value);need(custody.heldPrivateWindowsBytes(input,16384).equals(bytes));console.log(JSON.stringify(result));})().catch(error=>{const stage=typeof error.archiveStage==='string'&&/^[a-z-]{1,32}$/.test(error.archiveStage)?error.archiveStage:'input';console.error('Native Windows archive-only guest stopped at '+stage+'; native build and private partials preserved. No publication or installation.');process.exitCode=1;});
}
