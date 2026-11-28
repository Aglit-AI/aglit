#!/usr/bin/env node
'use strict';
// Produce a separate Store upload from the original, closed Host compilation.
// Never selects an EXE receipt, publishes, installs, changes trust or claims QA.
const os=require('node:os');
const fs=require('node:fs'),path=require('node:path'),crypto=require('node:crypto');
const {spawnSync,execFileSync}=require('node:child_process');
const {desktopPath,toolchainPath,toolchainRequire}=require('../../../scripts/deploy/store-controller-toolchain.cjs');
const root=path.resolve(__dirname,'../../..'),own=toolchainRequire(root);
const need=(value,message)=>{if(!value)throw Error(message);};
const custody=require('../../../scripts/deploy/customer-controller-windows-custody.cjs');
const receipts=require('../../../scripts/deploy/package-build-receipt.cjs');
const {controllerOutput}=require('../../../scripts/deploy/controller-output-layout.cjs');
const native=require('../../../scripts/deploy/package-cd-windows-native-input.cjs');
const {options}=require('./windows-store-options.cjs');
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
const git=args=>execFileSync('git',args,{cwd:root,encoding:'utf8',windowsHide:true,timeout:30000}).trim();
function run(file,args,env){const result=spawnSync(file,args,{cwd:root,env,stdio:'inherit',windowsHide:true});if(result.error)throw result.error;need(result.status===0&&!result.signal,'Original Store packaging command failed');}
async function build(mode){
 need(process.platform==='win32'&&process.arch==='x64','Native Windows x64 Store packaging required');
 custody.admitCanonicalWindowsQueues(root);
 const source=receipts.sourceHead(root),receiptPath=path.join(root,'.deploy-state/host-app-package.json');
 const receiptBytes=custody.heldBytes(receiptPath,65536),built=JSON.parse(receiptBytes);
 receipts.validateBuild(built,'host-app','win');
 need(built.source===source&&built.windowsSigningPolicy==='unsigned-build-only','Current original unsigned native Host build required before Store packaging');
 const suffix=path.basename(built.directory).match(/^customer-([a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12})$/)?.[1];
 need(suffix&&path.dirname(built.directory)===path.join(root,'release'),'Original Host build namespace required');
 const admission=await native.admit({sourceRoot:root,source,packageName:'host-app',toolPackage:toolchainPath()===desktopPath?'desktop-store-controller':'host-app',selector:process.env.AGLIT_PACKAGE_CD_NATIVE_BUILD_INPUT});
 let completed;
 try{
 native.verifyBuild({sourceRoot:root,source,packageName:'host-app',buildReceiptPath:receiptPath,identity:admission.identity});
 const actual=await receipts.assets(built.directory,built.version,'host-app','win');
 need(JSON.stringify(actual)===JSON.stringify(built.assets),'Original Host package assets changed');
 const identity=JSON.parse(fs.readFileSync(path.join(root,'packages/desktop-app/windows-store-identity.json')));
 const appx=options(identity,mode),id=crypto.randomUUID(),releaseRoot=path.join(root,'release'),work=path.join(releaseRoot,'windows-store-'+id),resources=path.join(work,'resources');
 custody.createPrivateWindowsChild(releaseRoot,work);custody.createPrivateWindowsChild(work,resources);custody.createPrivateWindowsChild(resources,path.join(resources,'appx'));
 const icon=path.join(work,'source-icon.png'),iconBytes=execFileSync('git',['show',source+':assets/icons/windows-icon-256x256.png'],{cwd:root,windowsHide:true,maxBuffer:1048576});
 custody.writePrivateWindowsFile(icon,iconBytes);
 const ps=path.win32.join(process.env.SystemRoot,'System32/WindowsPowerShell/v1.0/powershell.exe');
 need(execFileSync(ps,['-NoLogo','-NoProfile','-NonInteractive','-WindowStyle','Hidden','-Command',ICON_SCRIPT],{input:JSON.stringify({source:icon,destination:path.join(resources,'appx')}),encoding:'utf8',windowsHide:true,timeout:30000}).trim()==='icons-ready','Native Aglit Store icons required');
 const manifestSource='packages/desktop-app/resources/windows-store-manifest.xml',manifestBytes=execFileSync('git',['show',source+':'+manifestSource],{cwd:root,windowsHide:true,maxBuffer:65536});
 need(fs.readFileSync(path.join(root,manifestSource)).equals(manifestBytes),'Frozen Store billing manifest required');
 custody.writePrivateWindowsFile(path.join(resources,'AppxManifest.xml'),manifestBytes);
 const output=path.join(releaseRoot,'customer-'+crypto.randomBytes(6).toString('hex'));
 // MakePri's MAX_PATH includes the terminating NUL; check every generated asset.
 const indexedAssets=fs.readdirSync(path.join(resources,'appx'));
 need(indexedAssets.length>0&&indexedAssets.every(name=>
  path.join(output,'__appx-x64','appx','assets',name).length<260),
  'Windows Store resource paths exceed MakePri MAX_PATH; shorten the canonical build root');
 const controller=path.join(controllerOutput(root,source,suffix),'customer-controller-build.json'),entry=path.join(releaseRoot,'github-build-'+suffix,'customer-controller-entry.json');
 const env=native.environment(process.env,admission);
 Object.assign(env,{NODE_ENV:'production',CSC_IDENTITY_AUTO_DISCOVERY:'false',AGLIT_CUSTOMER_WINDOWS_SIGNED:'0',AGLIT_CUSTOMER_ENTRY_MANIFEST:entry,AGLIT_CUSTOMER_CONTROLLER_BUILD:controller,AGLIT_CUSTOMER_OAUTH_PROXY_DIRECTORY:path.join(releaseRoot,'github-build-'+suffix,'oauth-proxy'),AGLIT_CUSTOMER_OUTPUT_DIR:output,AGLIT_PACKAGE_RELEASE_VERSION:built.version,AGLIT_CUSTOMER_WINDOWS_STORE_MODE:mode,AGLIT_CUSTOMER_WINDOWS_STORE_RESOURCES:resources});
 await admission.verify();
 run(process.execPath,[own.resolve('electron-builder/cli.js'),'--publish','never','--projectDir',path.join(root,toolchainPath()),'--config',path.join(root,'packages/desktop-app/electron-builder.windows-store.config.cjs'),'--win','appx','--x64'],env);
 await admission.verify();
 const name=appx.artifactName.replace('$'+'{version}',built.version),artifact=path.join(output,name),expectedPath=path.join(work,'expected-identity.json');
 const expected=Object.fromEntries(['identityName','publisher','publisherDisplayName','displayName','applicationId'].map(key=>[key,appx[key]]));expected.version=built.version;
 custody.writePrivateWindowsFile(expectedPath,Buffer.from(JSON.stringify(expected)+'\n'));
 const inspection=JSON.parse(execFileSync('python',['-I','-B',path.join(root,'packages/desktop-app/scripts/inspect-windows-store-package.py'),artifact,path.join(output,'win-unpacked'),expectedPath],{cwd:root,encoding:'utf8',windowsHide:true,timeout:300000,maxBuffer:65536}));
 need(inspection.kind==='aglit-native-windows-store-byte-inspection-v1'&&inspection.storeSigned===false&&inspection.installed===false,'Actual native Store byte inspection required');
 const proof=custody.admitWindowsArtifactFiles([artifact])[0];
 let upload;
 if(mode==='store'){
  const uploadFile=path.join(output,name.replace(/\.appx$/,'.appxupload'));
  const wrapped=JSON.parse(execFileSync('python',['-I','-B',path.join(root,'packages/desktop-app/scripts/create-windows-store-upload.py'),artifact,uploadFile,proof.sha256],{cwd:root,encoding:'utf8',windowsHide:true,timeout:300000,maxBuffer:65536}));
  const admitted=custody.admitWindowsArtifactFiles([uploadFile])[0];
  need(wrapped.kind==='aglit-windows-store-upload-container-v1'&&wrapped.appxSha256===proof.sha256&&wrapped.sha256===admitted.sha256&&wrapped.bytes===admitted.bytes&&wrapped.published===false&&wrapped.storeSigned===false,'Original Store upload container required');
  upload={file:uploadFile,bytes:admitted.bytes,sha256:admitted.sha256};
 }
 need(custody.heldPrivateWindowsBytes(receiptPath,65536).equals(receiptBytes)&&receipts.sourceHead(root)===source,'Original Host source or build selector changed');
 await admission.verify();
 const record={kind:'aglit-windows-store-upload-build-v1',mode,sourceCommit:source,version:built.version,productId:identity.productId,identity:expected,file:artifact,bytes:proof.bytes,sha256:proof.sha256,originalHostReceiptSha256:crypto.createHash('sha256').update(receiptBytes).digest('hex'),inspection,...(upload?{upload}:{}),storeSigned:false,published:false,installationVerified:false};
 const recordFile=path.join(work,'store-package.json'),recordBytes=Buffer.from(JSON.stringify(record,null,2)+'\n');
 custody.writePrivateWindowsFile(recordFile,recordBytes);
 completed={recordFile,recordBytes,result:{output,artifact,...(upload?{uploadArtifact:upload.file}:{}),record:recordFile,storeSigned:false,published:false,installationVerified:false}};
 }finally{await admission.verify();}
 if(mode==='store')require('./windows-store-selection.cjs').select(root,completed.recordFile,completed.recordBytes,receiptBytes);
 console.log(JSON.stringify(completed.result));
}
async function main(){
 const args=process.argv.slice(2);
 if(args.length===1&&args[0]==='--help'){console.log('Build a Store AppX from the current genuine native Host build. Optional --local-test creates an unsigned identity that cannot impersonate the Store package. No signing, publication, installation or trust changes.');return;}
 need(process.platform==='win32'&&process.arch==='x64','Native Windows x64 Store packaging required');
 if(args.length===2&&args[0]==='--native-build'&&['store','local-test'].includes(args[1]))return build(args[1]);
 need(args.length===0||args.length===1&&args[0]==='--local-test','Use optional --local-test; unknown Store inputs are rejected');
 // A background controller can launch this wrapper at BelowNormal. Its two
 // native lease owners and their Store child require Windows Normal priority.
 os.setPriority(os.constants.priority.PRIORITY_NORMAL);
 const env={...process.env,AGLIT_LOW_RESOURCE_SERIALIZE:'1'};
 for(const key of ['AGLIT_LOW_RESOURCE_ALLOW_CONCURRENT','AGLIT_LOW_RESOURCE_ACTIVE','AGLIT_LOW_RESOURCE_LEASE_HELD','AGLIT_HEAVY_DEPLOY_LEASE_OWNER_PID','AGLIT_HEAVY_DEPLOY_RELEASE_SIGNAL_PATH','AGLIT_HEAVY_DEPLOY_LOCK_ROOT','AGLIT_DEPLOY_WORK_DIR','AGLIT_LOW_RESOURCE_LOCK_ROOT'])delete env[key];
 run(process.execPath,[path.join(root,'scripts/deploy/with-heavy-deploy-lease.js'),'--label','host-app-store-package','--wait-ms','60000','--',process.execPath,path.join(root,'scripts/dev/low-resource-run.js'),'--',process.execPath,__filename,'--native-build',args.length?'local-test':'store'],env);
}
function cli(){void main().catch(error=>{console.error(error.message);process.exitCode=1;});}
module.exports={main,ICON_SCRIPT,cli};
if(require.main===module)cli();
