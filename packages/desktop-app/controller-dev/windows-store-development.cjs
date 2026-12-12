'use strict';
// Native Windows development registration. Source stays live; Electron/native
// dependencies are copied once. This is a distinct development identity, never
// the Store publisher identity and never a release/signing acceptance receipt.
const fs=require('node:fs'),path=require('node:path'),crypto=require('node:crypto');
const {execFileSync}=require('node:child_process');
const custody=require('../../../scripts/deploy/customer-controller-windows-custody.cjs');
const {options}=require('../scripts/windows-store-options.cjs');
const ICON_SCRIPT=String.raw`
$ErrorActionPreference='Stop'
$r=[Console]::In.ReadToEnd()|ConvertFrom-Json
Add-Type -AssemblyName System.Drawing
$image=[Drawing.Bitmap]::FromFile($r.source)
try {
 # Remove baked-in transparent margins, preserving the cutout and its proportions.
 $left=$image.Width;$top=$image.Height;$right=-1;$bottom=-1
 for($y=0;$y -lt $image.Height;$y++){
  for($x=0;$x -lt $image.Width;$x++){
   if($image.GetPixel($x,$y).A -gt 0){
    $left=[Math]::Min($left,$x);$top=[Math]::Min($top,$y)
    $right=[Math]::Max($right,$x);$bottom=[Math]::Max($bottom,$y)
   }
  }
 }
 if($right -lt 0){throw 'Visible Store icon required'}
 $sourceRect=New-Object Drawing.Rectangle $left,$top,($right-$left+1),($bottom-$top+1)
 $specs=@(@('StoreLogo.png',50,50),@('Square150x150Logo.png',150,150),@('Square44x44Logo.png',44,44),@('Wide310x150Logo.png',310,150))
 # All three forms prevent Windows from adding a backplate in either theme.
 foreach($size in @(16,20,24,30,32,36,40,48,60,64,72,80,96,256)){
  foreach($form in @('','_altform-unplated','_altform-lightunplated')){
   $specs+=,@("Square44x44Logo.targetsize-$size$form.png",$size,$size)
  }
 }
 foreach($spec in $specs){
  $file=Join-Path $r.destination $spec[0]
  if(Test-Path -LiteralPath $file){throw 'New Store asset required'}
  $bitmap=New-Object Drawing.Bitmap ([int]$spec[1]),([int]$spec[2])
  $graphics=[Drawing.Graphics]::FromImage($bitmap)
  try {
   $graphics.Clear([Drawing.Color]::Transparent)
   $graphics.InterpolationMode=[Drawing.Drawing2D.InterpolationMode]::HighQualityBicubic
   $graphics.PixelOffsetMode=[Drawing.Drawing2D.PixelOffsetMode]::HighQuality
   $scale=0.94*[Math]::Min([int]$spec[1]/$sourceRect.Width,[int]$spec[2]/$sourceRect.Height)
   $width=[int][Math]::Round($sourceRect.Width*$scale);$height=[int][Math]::Round($sourceRect.Height*$scale)
   $destinationRect=New-Object Drawing.Rectangle ([int](($spec[1]-$width)/2)),([int](($spec[2]-$height)/2)),$width,$height
   $graphics.DrawImage($image,$destinationRect,$sourceRect,[Drawing.GraphicsUnit]::Pixel)
   $bitmap.Save($file,[Drawing.Imaging.ImageFormat]::Png)
  } finally {$graphics.Dispose();$bitmap.Dispose()}
 }
} finally {$image.Dispose()}
[Console]::Write('icons-ready')
`;
const sha=bytes=>crypto.createHash('sha256').update(bytes).digest('hex');
const xml=value=>String(value).replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&apos;'}[c]));
function powershell(script,input,timeout=120000){
 const env={...process.env};for(const name of Object.keys(env))if(name.toLowerCase()==='psmodulepath')delete env[name];
 return execFileSync(path.join(process.env.SystemRoot,'System32/WindowsPowerShell/v1.0/powershell.exe'),
 ['-NoLogo','-NoProfile','-NonInteractive','-WindowStyle','Hidden','-EncodedCommand',Buffer.from(script,'utf16le').toString('base64')],
 {input:JSON.stringify(input),encoding:'utf8',env,windowsHide:true,timeout,maxBuffer:65536}).trim();
}
function nativeProcessBirth(pid){
 return powershell("$ErrorActionPreference='Stop';$r=[Console]::In.ReadToEnd()|ConvertFrom-Json;try{$p=[Diagnostics.Process]::GetProcessById($r.pid)}catch [ArgumentException]{return};try{$p.StartTime.ToUniversalTime().ToFileTimeUtc().ToString()}catch [InvalidOperationException]{return}finally{$p.Dispose()}",{pid},15000);
}
function directory(file,privacy=true){if(!fs.existsSync(file))custody.createPrivateWindowsDirectory(file);custody.admitWindowsDirectory(file,privacy);}
async function prepareWindowsStoreDevelopment(electron,host){
 if(process.platform!=='win32'||process.arch!=='x64'||path.resolve(host)!==host||!path.isAbsolute(electron))throw Error('Native source development required');
 console.log('Host source Store: checking development layout');
 const root=path.resolve(host,'../..'),desktop=path.join(root,'packages/desktop-app'),work=path.join(host,'.dev/windows-store-development');directory(work,false);
 const identity=JSON.parse(fs.readFileSync(path.join(desktop,'windows-store-identity.json'),'utf8'));
 const selected=options(identity,'local-test'),identityHelper=require('./windows-source-identity.cjs');
 const selection=identityHelper.selectIdentity({host,base:identity.identityName,custody,powershell});
 selected.identityName=selection.identity?selection.identity.name:identity.identityName+'.Dev.'+sha(Buffer.from(fs.realpathSync(host))).slice(0,8);selected.publisher='CN=Aglit Source Development';
 const electronRoot=fs.realpathSync(path.dirname(electron));
 // A synced project intentionally has no .git; use its checked-out icon and say so.
 const iconRelative='assets/icons/windows-icon-256x256.png';
 const iconBytes=fs.existsSync(path.join(root,'.git'))
  ?execFileSync('git',['-c','maintenance.auto=false','-c','gc.auto=0','show','HEAD:'+iconRelative],{cwd:root,windowsHide:true,maxBuffer:1048576})
  :(console.warn('[dev] Synced project has no .git; using the checked-out '+iconRelative+' for the development package icon.'),fs.readFileSync(path.join(root,iconRelative)));
 const storeManifest=path.join(desktop,'resources/windows-store-manifest.xml');
 const envelopeInputs=['windows-store-development-priconfig.xml','windows-store-billing.cpp','windows-store-billing.manifest'];
 const runtimeKey=sha(Buffer.concat([fs.readFileSync(electron),Buffer.from('native-package-v6|'+JSON.stringify(selected)+'|'+fs.realpathSync(host)),Buffer.from(ICON_SCRIPT),iconBytes,fs.readFileSync(storeManifest),...envelopeInputs.map(file=>fs.readFileSync(path.join(__dirname,file))),fs.readFileSync(path.join(desktop,'scripts/windows-host-execution.cjs'))])).slice(0,20);
 // A new layout needs a distinct AppX full name; re-registering the same version
 // can leave Windows pointing at the previous layout and its cached icon assets.
 const developmentVersion=[1,...[0,4,8].map(offset=>parseInt(runtimeKey.slice(offset,offset+4),16))].join('.');
 const layout=path.join(work,'layout-'+runtimeKey),target=path.join(layout,'app');
 if(!fs.existsSync(layout)){
  directory(layout,false);directory(target,false);
  fs.cpSync(electronRoot,target,{recursive:true,errorOnExist:true,force:false});
  if(sha(fs.readFileSync(path.join(target,path.basename(electron))))!==sha(fs.readFileSync(electron)))throw Error('Original development Electron bytes required');
  const kit=path.join(process.env['ProgramFiles(x86)'],'Windows Kits/10/bin');
  const version=fs.readdirSync(kit).filter(value=>/^10\.0\.[0-9]+\.0$/.test(value)).sort((a,b)=>b.localeCompare(a,undefined,{numeric:true}))[0];
  const mt=path.join(kit,version,'x64/mt.exe'),image=path.join(target,path.basename(electron)),nativeManifest=path.join(layout,'electron-execution.manifest');
  execFileSync(mt,['-nologo','-inputresource:'+image+';#1','-out:'+nativeManifest],{windowsHide:true,timeout:30000,stdio:['ignore','pipe','pipe']});
  const original=fs.readFileSync(nativeManifest,'utf8'),level=require('../scripts/windows-host-execution.cjs').requestedExecutionLevel;
  if(level!=='asInvoker'||!original.includes('level="asInvoker"')||!original.includes('uiAccess="false"'))throw Error('Standard-user source execution manifest required');

 }
 custody.admitWindowsDirectory(layout,false);
 const assets=path.join(layout,'assets');
 if(!fs.existsSync(assets)){
  directory(assets,false);
  const source=path.join(assets,'source.png');
  fs.writeFileSync(source,iconBytes,{flag:'wx'});
  if(powershell(ICON_SCRIPT,{source,destination:assets})!=='icons-ready')throw Error('Native development icons unavailable');
 }
 const billing=path.join(target,'resources/store-billing');
 if(!fs.existsSync(billing)){
  const compiled=require('./build-windows-store-billing.cjs').buildWindowsStoreBilling({root,output:path.join(work,'billing-'+crypto.randomUUID())});
  directory(billing,false);fs.copyFileSync(compiled.executable,path.join(billing,'AglitStoreBilling.exe'),fs.constants.COPYFILE_EXCL);
 }
 const replacements={identityName:selected.identityName,arch:'x64',publisher:selected.publisher,version:developmentVersion,displayName:'Aglit Source Development',publisherDisplayName:selected.publisherDisplayName,description:'Aglit Windows source development',logo:'assets\\StoreLogo.png',resourceLanguages:'<Resource Language="en-US"/>',minVersion:selected.minVersion,maxVersionTested:selected.maxVersionTested,capabilities:'<Capabilities>'+selected.capabilities.map(name=>'<rescap:Capability Name="'+xml(name)+'"/>').join('')+'</Capabilities>',applicationId:selected.applicationId,executable:'app\\'+path.basename(electron),backgroundColor:selected.backgroundColor,square150x150Logo:'assets\\Square150x150Logo.png',square44x44Logo:'assets\\Square44x44Logo.png',lockScreen:'',defaultTile:'',splashScreen:'',extensions:''};
 const raw=new Set(['resourceLanguages','capabilities','lockScreen','defaultTile','splashScreen','extensions']);
 const manifest=fs.readFileSync(storeManifest,'utf8').replace(/\$\{([a-zA-Z0-9]+)\}/g,(_,key)=>{if(!Object.hasOwn(replacements,key))throw Error('Unknown Store manifest field');return raw.has(key)?replacements[key]:xml(replacements[key]);});
 const manifestPath=path.join(layout,'AppxManifest.xml');
 if(!fs.existsSync(manifestPath))fs.writeFileSync(manifestPath,manifest,{flag:'wx'});
 else if(fs.readFileSync(manifestPath,'utf8')!==manifest)throw Error('Existing development registration differs; reset the development registration');
 // Package code must be readable by Windows package activation. Private launch
 // requests and VM profiles are siblings outside this code-only directory.
 if(fs.realpathSync(layout)!==layout||path.dirname(layout)!==work)throw Error('Original code layout required');
 execFileSync(path.join(process.env.SystemRoot,'System32/icacls.exe'),[layout,'/grant','*S-1-15-2-1:(OI)(CI)RX','*S-1-15-2-2:(OI)(CI)RX','/T','/L','/Q'],{windowsHide:true,timeout:30000,stdio:['ignore','pipe','pipe']});
 custody.admitWindowsDirectory(layout,false);
 const registeredLayout=path.join(work,'registered-'+runtimeKey);
 if(!fs.existsSync(registeredLayout)){
  const kit=path.join(process.env['ProgramFiles(x86)'],'Windows Kits/10/bin');
  const version=fs.readdirSync(kit).filter(value=>/^10\.0\.[0-9]+\.0$/.test(value)).sort((a,b)=>b.localeCompare(a,undefined,{numeric:true}))[0];
  const makeappx=path.join(kit,version,'x64/makeappx.exe'),archive=path.join(work,'runtime-'+runtimeKey+'.appx');
  console.log('Host source Store: preparing native package metadata once');
  // Starting at assets/ flattens it out of the PRI resource keys, so Windows
  // cannot resolve the manifest's assets/ logo variants and adds a backplate.
  const iconIndex=path.join(work,'icon-index-'+runtimeKey),indexAssets=path.join(iconIndex,'assets');
  directory(iconIndex,false);directory(indexAssets,false);
  for(const name of fs.readdirSync(assets))if(name!=='source.png')fs.copyFileSync(path.join(assets,name),path.join(indexAssets,name));
  execFileSync(path.join(kit,version,'x64/makepri.exe'),['new','/Overwrite','/Manifest',manifestPath,'/ProjectRoot',iconIndex,'/ConfigXml',path.join(__dirname,'windows-store-development-priconfig.xml'),'/OutputFile',path.join(layout,'resources.pri')],{windowsHide:true,timeout:30000,stdio:['ignore','pipe','pipe']});
  execFileSync(makeappx,['pack','/d',layout,'/p',archive,'/o','/nc'],{windowsHide:true,timeout:120000,stdio:['ignore','pipe','pipe']});
  execFileSync(makeappx,['unpack','/p',archive,'/d',registeredLayout,'/o'],{windowsHide:true,timeout:120000,stdio:['ignore','pipe','pipe']});
 }
 if(fs.realpathSync(registeredLayout)!==registeredLayout||path.dirname(registeredLayout)!==work)throw Error('Original registered source layout required');
 execFileSync(path.join(process.env.SystemRoot,'System32/icacls.exe'),[registeredLayout,'/grant','*S-1-15-2-1:(OI)(CI)RX','*S-1-15-2-2:(OI)(CI)RX','/T','/L','/Q'],{windowsHide:true,timeout:30000,stdio:['ignore','pipe','pipe']});
 custody.admitWindowsDirectory(registeredLayout,false);
 console.log('Host source Store: checking native registration');
 const registration=JSON.parse(powershell(String.raw`
$ErrorActionPreference='Stop';$ProgressPreference='SilentlyContinue';$r=[Console]::In.ReadToEnd()|ConvertFrom-Json
$p=@(Get-AppxPackage -Name $r.name)
if($p.Count -gt 1){throw 'One original development registration required'}
if($p.Count -eq 1){
 if(!$p[0].IsDevelopmentMode -or $p[0].Publisher -cne $r.publisher){throw 'Unrelated development registration preserved'}
 if((Split-Path -Parent $p[0].InstallLocation) -ine $r.work){throw 'Original development registration required'}
 }elseif($r.familyName){throw 'Original development registration missing'}
if(!$p.Count -or $p[0].InstallLocation -ine $r.layout){
 $key='HKLM:\SOFTWARE\Microsoft\Windows\CurrentVersion\AppModelUnlock'
 if((Get-ItemProperty -LiteralPath $key -ErrorAction SilentlyContinue).AllowDevelopmentWithoutDevLicense -ne 1){
  New-Item -Path $key -Force|Out-Null
  New-ItemProperty -LiteralPath $key -Name AllowDevelopmentWithoutDevLicense -Value 1 -PropertyType DWord -Force|Out-Null
 }
 Add-AppxPackage -Path $r.manifest -Register -ForceUpdateFromAnyVersion -ErrorAction Stop
 $p=@(Get-AppxPackage -Name $r.name)
}
if($p.Count -ne 1 -or $p[0].InstallLocation -ine $r.layout -or !$p[0].IsDevelopmentMode -or $p[0].Publisher -cne $r.publisher -or ($r.familyName -and $p[0].PackageFamilyName -cne $r.familyName)){throw 'Native development registration unavailable'}
@{name=$p[0].Name;fullName=$p[0].PackageFullName;familyName=$p[0].PackageFamilyName;layout=$p[0].InstallLocation;development=$p[0].IsDevelopmentMode}|ConvertTo-Json -Compress
`,{name:selected.identityName,publisher:selected.publisher,work,layout:registeredLayout,manifest:path.join(registeredLayout,'AppxManifest.xml'),familyName:selection.identity?.familyName}));
 const receipt={kind:'aglit-windows-store-source-registration-v1',...registration,electronSha256:sha(fs.readFileSync(path.join(registeredLayout,'app',path.basename(electron)))),originalElectronSha256:sha(fs.readFileSync(electron)),executionLevel:require('../scripts/windows-host-execution.cjs').requestedExecutionLevel,manifestSha256:sha(Buffer.from(manifest))};
 fs.writeFileSync(path.join(work,'registration.json'),JSON.stringify(receipt)+'\n');
 selection.identity??={kind:identityHelper.kind,name:receipt.name,publisher:selected.publisher,familyName:receipt.familyName,...selection.owner};
 identityHelper.storeIdentity(selection,custody);
 identityHelper.assertOwner(selection.identity,JSON.parse(powershell(identityHelper.nativeOwner,{})));
 console.log(JSON.stringify({kind:receipt.kind,name:receipt.name,development:receipt.development,sourceLoop:'compiled-entry-no-package-rebuild'}));
 return {executable:path.join(registeredLayout,'app',path.basename(electron)),registration:receipt};
}
async function launchWindowsStoreDevelopment(electron,host,args,{shouldStop=()=>false}={}){
 const env={...process.env,NODE_ENV:'development'};
 for(const key of Object.keys(env))if(key.startsWith('AGLIT_')||['ELECTRON_RUN_AS_NODE','NODE_OPTIONS','NODE_EXTRA_CA_CERTS','ELECTRON_OVERRIDE_DIST_PATH'].includes(key)||key.toLowerCase()==='psmodulepath')delete env[key];
 if(shouldStop())return;const {executable,registration}=await prepareWindowsStoreDevelopment(electron,host);if(shouldStop())return;
 const work=path.join(host,'.dev/windows-store-development');
 const launches=path.join(work,'launches');directory(launches);
 const launchDirectory=path.join(launches,crypto.randomUUID());directory(launchDirectory);
 const file=path.join(launchDirectory,'launch.json');
 custody.writePrivateWindowsFile(file,Buffer.from(JSON.stringify({kind:'aglit-windows-store-source-launch-v1',familyName:registration.familyName,args})));
 for(const name of ['windows-store-entry.cjs','windows-store-context.ps1'])fs.copyFileSync(path.join(__dirname,name),path.join(host,'.dev',name));
 const quote=value=>!/[\s"]/.test(value)?value:'"'+value.replace(/(\\*)"/g,'$1$1\\"').replace(/(\\+)$/,'$1$1')+'"';
 const activation=JSON.parse(powershell(fs.readFileSync(path.join(__dirname,'windows-store-activate.ps1'),'utf8'),{aumid:registration.familyName+'!Aglit',arguments:[path.join(host,'.dev/windows-store-entry.cjs'),'--source-launch='+file,...args.filter(value=>value==='--background'||value==='--show-host')].map(quote).join(' ')}));
 if(!Number.isSafeInteger(activation.pid)||activation.pid<=0||!fs.existsSync(executable))throw Error('Native source activation unavailable');
 console.log('Windows Store-context source development log: '+path.join(launchDirectory,'host.log'));
 const stop=()=>{const file=path.join(launchDirectory,'stop.json');if(!fs.existsSync(file))fs.writeFileSync(file,JSON.stringify({kind:'aglit-source-development-quit-v1'}),{flag:'wx'});};
 for(const signal of ['SIGINT','SIGTERM'])process.once(signal,stop);
 const result=path.join(launchDirectory,'result.json');
 const birth=nativeProcessBirth(activation.pid);
 const ownerStop=message=>{if(message&&Object.keys(message).join(',')==='kind'&&message.kind==='aglit-development-stop-v1')stop();else if(message&&Object.keys(message).sort().join(',')==='id,kind,pid'&&message.kind==='aglit-source-pid-check-v1'&&/^[a-f0-9-]{36}$/.test(message.id)&&message.pid===activation.pid){let valid=false;try{const current=nativeProcessBirth(activation.pid),context=JSON.parse(powershell(fs.readFileSync(path.join(__dirname,'windows-store-context.ps1'),'utf8'),{pid:activation.pid,file}));valid=/^[0-9]+$/.test(birth)&&current===birth&&context.fullName===registration.fullName&&context.familyName===registration.familyName&&context.elevated===false&&context.appContainer===false;}catch{}if(process.send)process.send({kind:'aglit-source-pid-proof-v1',id:message.id,valid});}};
 process.on('message',ownerStop);if(shouldStop())stop();let readyReported=false,nextLivenessCheck=Date.now()+10000;
 const durationAt=args.indexOf('--duration-ms'),duration=durationAt>=0?Number(args[durationAt+1]):null;
 const deadline=duration===null?Infinity:Date.now()+duration+90000;
 try{
  // A bounded diagnostic can close before this poll. Its original private
  // completion receipt remains authoritative; a missing receipt still fails.
  if(!/^[0-9]+$/.test(birth)&&!fs.existsSync(result))throw Error('Original native source process exited before ownership was established');
  while(!fs.existsSync(result)){
   // A crashed controller cannot acknowledge stop. Preserve its evidence and
   // compare native birth times so a reused PID cannot keep this owner alive.
   if(Date.now()>=nextLivenessCheck){
    const currentBirth=nativeProcessBirth(activation.pid);nextLivenessCheck=Date.now()+10000;
    if(currentBirth!==birth&&!fs.existsSync(result))throw Error('Original native source process exited without a completion receipt; its original launch evidence is preserved');
   }
   if(!readyReported&&fs.existsSync(path.join(launchDirectory,'controller-ready.json'))){const ready=JSON.parse(custody.heldPrivateWindowsBytes(path.join(launchDirectory,'controller-ready.json'),256));if(Object.keys(ready).sort().join(',')!=='electronVersion,kind,nodeModuleVersion,pid'||ready.kind!=='aglit-native-development-host-ready-v1'||ready.pid!==activation.pid||!/^\d+\.\d+\.\d+$/.test(ready.electronVersion)||!/^[1-9][0-9]{1,3}$/.test(ready.nodeModuleVersion))throw Error('Original native controller readiness required');
    if(args.includes('--shared-desktop-development'))require('./prepare-windows-desktop-development-envelope.cjs').prepareWindowsDesktopDevelopmentEnvelope({host,executable,electronVersion:ready.electronVersion,nodeModuleVersion:ready.nodeModuleVersion});readyReported=true;if(process.send)process.send({kind:ready.kind,pid:ready.pid});}
   if(Date.now()>deadline){stop();throw Error('Bounded native source shutdown remains unconfirmed');}await new Promise(resolve=>setTimeout(resolve,500));}
  // This exit receipt grants no access. Its parent is the original private
  // launch directory; an elevated app can legitimately own the receipt as Administrators.
  const stat=fs.lstatSync(result);if(!stat.isFile()||stat.isSymbolicLink()||stat.nlink!==1||stat.size<1||stat.size>4096||fs.realpathSync(result)!==result)throw Error('Original bounded source exit receipt required');
  const value=JSON.parse(fs.readFileSync(result,'utf8'));
  if(Object.keys(value).join(',')!=='exitCode')throw Error('Closed source exit receipt required');
  if(!Number.isInteger(value.exitCode)||value.exitCode<0||value.exitCode>255)throw Error('Native source completion unavailable');
  console.log(fs.readFileSync(path.join(launchDirectory,'host.log'),'utf8'));
  process.exitCode=value.exitCode;
 }finally{for(const signal of ['SIGINT','SIGTERM'])process.removeListener(signal,stop);process.removeListener('message',ownerStop);}
}
module.exports={prepareWindowsStoreDevelopment,launchWindowsStoreDevelopment};
