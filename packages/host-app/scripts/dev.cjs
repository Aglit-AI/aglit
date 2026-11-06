#!/usr/bin/env node
'use strict';

// Mac development starts the actual signed Host, which owns VM setup and lifecycle.
// Windows development has its own composition; Mac never selects a Tart fallback.
if (process.platform === 'darwin') {
  require('./start-mac-host.cjs').main().catch(error => {
    console.error(error.message);
    process.exitCode = 1;
  });
} else {
const {randomUUID,createHash}=require('node:crypto');
const fs=require('node:fs'),path=require('node:path'),{spawn}=require('node:child_process');
const root=path.resolve(__dirname,'..'),output=path.join(root,'.dev');
let developmentCompiler;
let ownerStopRequested=false;const ownerStop=message=>{if(message&&Object.keys(message).join(',')==='kind'&&message.kind==='aglit-development-stop-v1')ownerStopRequested=true;};process.on('message',ownerStop);
if(process.platform!=='win32')throw Error('Windows development required');
let resources=path.join(output,'resources'),fresh=true,paused=false,accountsOnly=false,profileId,existingVmCpus;
const args=process.argv.slice(2);
const adoptArgs=args.filter(value=>value.startsWith('--adopt-development-source='));
if(adoptArgs.length>1)throw Error('One original source required');
const adoptFrom=adoptArgs.length?adoptArgs[0].slice('--adopt-development-source='.length):undefined;
if(adoptArgs.length){if(!path.isAbsolute(adoptFrom)||path.resolve(adoptFrom)!==adoptFrom)throw Error('Absolute original Host source required');args.splice(args.indexOf(adoptArgs[0]),1);}
const sharedAt=args.indexOf('--shared-desktop-development'),sharedDesktop=sharedAt>=0;if(sharedDesktop)args.splice(sharedAt,1);if(sharedDesktop&&process.platform!=='win32')throw Error('Windows native shared development required');
const sourceArgs=args.filter(value=>value.startsWith('--aglit-host-source'));
if(sourceArgs.length){if(!sharedDesktop||sourceArgs.length!==2||sourceArgs.filter(value=>/^--aglit-host-source=[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/.test(value)).length!==1||sourceArgs.filter(value=>/^--aglit-host-source-transport=([1-9][0-9]{0,4}):[A-Za-z0-9+/=]+$/.test(value)&&Number(value.split('=')[1].split(':')[0])<=65535).length!==1)throw Error('Closed native Desktop source transport required');for(const value of sourceArgs)args.splice(args.indexOf(value),1);}

const cliSetupAt=args.indexOf('--cli-setup'),cliSetup=cliSetupAt>=0;if(cliSetup)args.splice(cliSetupAt,1);
const openVmmAt=args.indexOf('--openvmm-dev'),openVmm=openVmmAt>=0;if(openVmm)args.splice(openVmmAt,1);if(openVmm&&process.platform!=='win32')throw Error('OpenVMM requires Windows source development');
const compileAt=args.indexOf('--compile-only');let compileOnly=compileAt>=0;
if(compileOnly)args.splice(compileAt,1);
const inspectAt=args.indexOf('--inspect-setup'),inspectSetup=inspectAt>=0;
if(inspectSetup)args.splice(inspectAt,1);
if(args.includes('--background')&&args.includes('--bounded'))throw Error('Choose one bounded development flag');
const backgroundAt=args.findIndex(value=>value==='--bounded'||value==='--background'),background=backgroundAt>=0;
if(background)args.splice(backgroundAt,1);
const showAt=args.indexOf('--show-host'),showHost=showAt>=0;
if(showHost)args.splice(showAt,1);
const captureAt=args.indexOf('--capture-setup'),capture=captureAt>=0;
if(capture)args.splice(captureAt,1);
let duration=60000;
const durationAt=args.indexOf('--duration-ms');
if(durationAt>=0){const value=args[durationAt+1];if(!/^[0-9]+$/.test(value??''))throw Error('Bounded development duration required');duration=Number(value);args.splice(durationAt,2);}
if(!Number.isSafeInteger(duration)||duration<20000||duration>3600000||(capture&&!background)||(durationAt>=0&&!background))throw Error('Use --bounded [--duration-ms 20000..3600000] [--capture-setup]');
const resumeAt=args.indexOf('--resume-mini-computer'),resume=resumeAt>=0;
if(resume){args.splice(resumeAt,1);if(process.platform!=='win32'||!background)throw Error('Resume requires bounded Windows development');}
const refreshAt=args.indexOf('--refresh-development-application'),refreshApplication=refreshAt>=0;
if(refreshApplication)args.splice(refreshAt,1);
const stabilityAt=args.indexOf('--inspect-connection-stability'),inspectStability=stabilityAt>=0;
if(inspectStability)args.splice(stabilityAt,1);
const reconnectAt=args.indexOf('--inspect-reconnect'),inspectReconnect=reconnectAt>=0;
if(inspectReconnect)args.splice(reconnectAt,1);
if(inspectReconnect&&inspectStability)throw Error('Choose a short reconnect check or the full connection hold');
const toolReplyAt=args.indexOf('--inspect-tool-reply'),inspectToolReply=toolReplyAt>=0;
if(inspectToolReply)args.splice(toolReplyAt,1);
const replyAt=args.indexOf('--inspect-chat-reply'),inspectReply=replyAt>=0;
if(inspectReply)args.splice(replyAt,1);
const desktopUiAt=args.indexOf('--inspect-desktop-ui'),inspectDesktopUi=desktopUiAt>=0;
if(inspectDesktopUi)args.splice(desktopUiAt,1);
if(inspectDesktopUi&&(inspectReply||inspectToolReply))throw Error('Choose one native product inspection');
if(inspectDesktopUi&&(refreshApplication||inspectStability||inspectReconnect))throw Error('Desktop UI diagnosis uses the installed application without a model stability run');
if(inspectReply&&inspectToolReply)throw Error('Choose one native product inspection');
const engineControlAt=args.indexOf('--inspect-openvmm-control'),inspectEngineControl=engineControlAt>=0;
if(inspectEngineControl){args.splice(engineControlAt,1);if(!openVmm||!background||!resume)throw Error('Native engine control inspection requires bounded original OpenVMM resume');}
const nativeTabsAt=args.indexOf('--inspect-native-tabs'),inspectNativeTabs=nativeTabsAt>=0;
if(inspectNativeTabs){args.splice(nativeTabsAt,1);if(!resume)throw Error('Native tab diagnosis requires visible original resume');}
const productAt=args.indexOf('--inspect-product'),inspectProduct=productAt>=0||inspectReply||inspectToolReply||inspectDesktopUi;
if(productAt>=0)args.splice(productAt,1);
if(inspectProduct&&(!resume||duration<(inspectReply?360000:600000)))throw Error('Product inspection requires a bounded background resume');
if((refreshApplication||inspectStability||inspectReconnect)&&(!inspectProduct||duration<1200000))throw Error('Development refresh and stability require a bounded product check of at least 20 minutes');
let setupArgument;
const setupAt=args.findIndex(argument=>argument.startsWith('--set-up-computer='));
if(setupAt>=0){setupArgument=args.splice(setupAt,1)[0];if(process.platform!=='win32'||!background||!/^--set-up-computer=[A-Za-z0-9_-]{16,1024}$/.test(setupArgument))throw Error('Explicit background Windows setup operation required');}
let accountCopyArgument;
const accountCopyAt=args.findIndex(argument=>argument.startsWith('--allow-test-account-copy='));
if(accountCopyAt>=0){accountCopyArgument=args.splice(accountCopyAt,1)[0];if(process.platform!=='win32'||!background||!/^--allow-test-account-copy=[a-f0-9-]{36}$/.test(accountCopyArgument))throw Error('Scoped background test consent required');}
const newAt=args.indexOf('--new-mini-computer'),newComputer=newAt>=0;
if(newComputer){args.splice(newAt,1);if(process.platform!=='win32'||!background)throw Error('New Windows test computers require bounded development');}
let miniComputer;
for(let i=0;i<args.length;i++){if(args[i]==='--fresh-setup'){profileId=randomUUID();continue;}if(args[i]==='--profile-id'&&/^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/.test(args[i+1]??'')){profileId=args[++i];continue;}if(args[i]==='--no-memory-guard'){continue;}if(args[i]==='--accounts-only'){accountsOnly=true;continue;}if(args[i]==='--paused'){paused=true;continue;}if(args[i]==='--build-only'){compileOnly=true;continue;}if(args[i]==='--fresh'){fresh=true;continue;}if(args[i]==='--managed'){fresh=false;continue;}if(args[i]==='--existing-vm-cpus'&&/^[1-9][0-9]?$/.test(args[i+1]??'')){existingVmCpus=args[++i];continue;}if(args[i]==='--resources'&&path.isAbsolute(args[i+1]??'')){resources=args[++i];continue;}if(args[i].startsWith('--aglit-mini-computer=')&&!miniComputer&&/^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/.test(args[i].slice(22))){miniComputer=args[i];continue;}throw Error('Usage: dev [--managed] [--resources absolute-helper-directory] [--aglit-mini-computer=owned-uuid]');}
if(existingVmCpus&&(!fresh||process.platform!=='darwin'))throw Error('CPU editing applies only to the isolated Mac development VM');
if(resume&&(newComputer||setupArgument||accountsOnly))throw Error('Resume requires one existing mini computer');
if(newComputer&&miniComputer)throw Error('Choose a new computer or an existing profile');
if(process.platform==='win32'&&!fresh)throw Error('Windows development never adopts a managed employee');
if(background&&!fresh)throw Error('Background development never opens a managed employee');
if(cliSetup&&(!sharedDesktop||!background))throw Error('CLI setup requires bounded native shared development');

if(profileId&&(!fresh||miniComputer||newComputer||process.platform!=='darwin'))throw Error('Separate source development profile required');
if(profileId)console.info(JSON.stringify({kind:'aglit-development-profile-v1',profileId}));
fs.mkdirSync(output,{recursive:true,mode:0o700});
const tooling=path.join(output,'tooling/node_modules');
const resolve=name=>require.resolve(name,{paths:[root,tooling]});
(async()=>{
 require('./prepare-development-contract.cjs')();
 const esbuild=developmentCompiler=require(resolve('esbuild'));
 const sourceNative=require('./prepare-windows-store-source-native.cjs').prepareWindowsStoreSourceNative(root);
 const sourceUiDefine={__AGLIT_SOURCE_HOST_UI__:sharedDesktop?'true':'false',__AGLIT_WINDOWS_SOURCE_NATIVE_ROOT__:JSON.stringify(sourceNative.root),__AGLIT_WINDOWS_SOURCE_STORE_PACKAGE__:JSON.stringify(JSON.stringify(sourceNative.provenance.package))};
 const alias={'@aglit-ai/types':path.resolve(root,'../types/src/provider-types.ts'),'@aglit-ai/host-setup-shared/oauth-proxy-release':path.resolve(root,'../host-setup-shared/src/contracts/oauth-proxy-release.cjs')};
 for(const name of ['account-model-default','customer-oauth-account','customer-mac-store-engine'])alias['@aglit-ai/host-setup-shared/contracts/'+name]=path.resolve(root,'../host-setup-shared/src/contracts/'+name+'.ts');
 if(process.platform==='win32'){
  const entry=await esbuild.build({entryPoints:[path.resolve(root,'../desktop-app/electron/customer-windows-development-entry.ts')],bundle:true,write:false,platform:'node',format:'cjs',target:'node22',external:['electron','original-fs'],loader:{'.cs':'text','.ps1':'text'},alias,nodePaths:[tooling]});
  const bytes=Buffer.from(entry.outputFiles[0].contents),source=path.join(output,'windows-development-entry-source.cjs');
  fs.writeFileSync(source,'module.exports='+JSON.stringify({base64:bytes.toString('base64'),bytes:bytes.length,sha256:createHash('sha256').update(bytes).digest('hex')}));
  alias['aglit-windows-development-entry-source']=source;
 }
 if(process.platform==='win32'){
  const canary=await require('./build-windows-canary-probe.cjs')(esbuild,root,alias);
  const source=path.join(output,'windows-canary-probe-source.cjs');fs.writeFileSync(source,'module.exports='+JSON.stringify(canary));
  alias['aglit-windows-canary-diagnostic-source']=source;
 }
 if(process.platform==='win32'){
  fs.mkdirSync(resources,{recursive:true});
  const transport=require('../../host-setup-shared/src/contracts/customer-windows-host-transport.json').node;
  for(const [relative,expectedHash,expectedBytes] of [
   ['customer-windows-guest-baseline.json',sourceNative.provenance.guestBaselineDescriptorSha256,undefined],
   ['windows-host-transport/node.exe',transport.sha256,transport.bytes],
  ]){
   const admittedBytes=fs.readFileSync(path.join(sourceNative.root,relative));
   if((expectedBytes!==undefined&&admittedBytes.length!==expectedBytes)||createHash('sha256').update(admittedBytes).digest('hex')!==expectedHash)throw Error('Admitted Store development resource changed');
   const target=path.join(resources,relative),parent=path.dirname(target);
   fs.mkdirSync(parent,{recursive:true});
   if(fs.realpathSync(parent).toLowerCase()!==parent.toLowerCase())throw Error('Canonical development resources required');
   if(!fs.existsSync(target))fs.writeFileSync(target,admittedBytes,{flag:'wx',mode:0o600});
   const stat=fs.lstatSync(target);
   if(!stat.isFile()||stat.isSymbolicLink()||stat.nlink!==1||stat.size!==admittedBytes.length||fs.realpathSync(target).toLowerCase()!==target.toLowerCase()||!fs.readFileSync(target).equals(admittedBytes))throw Error('Existing development resource differs from the admitted Store package');
  }
  for(const name of ['customer-windows-unattended.xml','customer-windows-postinstall.cmd'])fs.copyFileSync(path.join(root,'electron',name),path.join(resources,name));
 }
 const nativeCompiler={entryPoints:[path.join(root,'dev/windows-main.ts')],outfile:path.join(output,'main.cjs'),bundle:true,define:sourceUiDefine,loader:{'.ps1':'text','.cs':'text','.py':'text','.sh':'text'},platform:'node',format:'cjs',target:'node22',external:['electron','original-fs'],alias,sourcemap:true,nodePaths:[tooling],...(process.platform==='win32'?{define:{...sourceUiDefine,'process.resourcesPath':JSON.stringify(resources)},plugins:[{name:'unpackaged-native-runtime',setup(build){build.onResolve({filter:/customer-windows-codex-resource$/},()=>({path:path.join(root,'dev/windows-codex-resource.ts')}));build.onResolve({filter:/customer-windows-openvmm-assets$/},args=>args.importer===path.join(root,'dev/windows-openvmm-assets.ts')?undefined:{path:path.join(root,'dev/windows-openvmm-assets.ts')});if(openVmm)build.onResolve({filter:/customer-windows-custody$/},()=>({path:path.join(root,'dev/openvmm-custody.ts')}));build.onResolve({filter:/customer-windows-profile-acl$/},args=>args.importer===path.join(root,'dev/windows-profile-acl.ts')?undefined:{path:path.join(root,'dev/windows-profile-acl.ts')});build.onResolve({filter:/customer-host-runtime$/},()=>({path:path.join(root,'dev/windows-runtime.ts')}));}}]}:{})};
 await esbuild.build(nativeCompiler);
 if(process.platform==='win32'){
  await esbuild.build({...nativeCompiler,entryPoints:[path.join(root,'dev/windows-storage-migration.ts')],outfile:path.join(output,'windows-storage-migration.cjs')});
  await esbuild.build({...nativeCompiler,entryPoints:[path.join(root,'dev/windows-source-storage-encoding.ts')],outfile:path.join(output,'windows-source-storage-encoding.cjs')});
 }

 const browserAlias={...alias};
 for(const name of ['react','react-dom'])browserAlias[name]=path.dirname(fs.realpathSync(resolve(name+'/package.json')));
 const browser=await esbuild.build({entryPoints:[path.join(root,'src/setup-renderer.tsx')],outfile:path.join(output,'setup.js'),bundle:true,platform:'browser',format:'iife',define:sourceUiDefine,target:'es2022',jsx:'automatic',alias:browserAlias,nodePaths:[tooling],metafile:true,sourcemap:true});
 const tailwind=require(resolve('tailwindcss')),postcss=require(resolve('postcss'));
 const content=Object.keys(browser.metafile.inputs).filter(file=>!file.includes('node_modules/')).map(file=>({raw:fs.readFileSync(file,'utf8'),extension:'tsx'}));
 const css=await postcss([tailwind({content,theme:{extend:{}},plugins:[]})]).process(fs.readFileSync(path.join(root,'src/setup.css'),'utf8'),{from:path.join(root,'src/setup.css')});
 fs.writeFileSync(path.join(output,'setup.css'),css.css);
 await esbuild.build({entryPoints:[path.join(root,'electron/customer-controller-preload.ts')],outfile:path.join(output,'preload.cjs'),bundle:true,platform:'node',format:'cjs',external:['electron']});
 await esbuild.build({entryPoints:[path.join(root,'src/preload.ts')],outfile:path.join(output,'setup-preload.cjs'),bundle:true,define:sourceUiDefine,platform:'node',format:'cjs',external:['electron']});

 if(adoptFrom&&(compileOnly||openVmm||newComputer||setupArgument||accountsOnly))throw Error('Source adoption requires original native Store development');
 if(compileOnly){esbuild.stop();console.log('Host development compilation passed');return;}
 if(process.platform==='win32'&&!sharedDesktop&&!accountsOnly&&!(openVmm&&setupArgument))await require('./prepare-development-console.cjs')();
 if(process.platform==='win32'){const helper=path.join(resources,'cli-proxy-api');if(!fs.existsSync(helper)){const {stageOAuthProxy}=await import('../../../scripts/dev/stage-oauth-proxy.mjs');await stageOAuthProxy(helper);}}
 const electron=require(resolve('electron'));
 const env={...process.env,NODE_ENV:'development'};delete env.ELECTRON_RUN_AS_NODE;
 if(process.platform==='win32')for(const key of Object.keys(env))if(key.startsWith('AGLIT_')||['NODE_OPTIONS','NODE_EXTRA_CA_CERTS','ELECTRON_OVERRIDE_DIST_PATH'].includes(key))delete env[key];
 // The source-only NAT guest receives authenticated direct ICE candidates.
 const nativeArgs=[path.join(output,'main.cjs'),...(openVmm?['--disable-features=WebRtcHideLocalIpsWithMdns']:[]),...(inspectSetup?['--remote-debugging-port=0','--remote-debugging-address=127.0.0.1']:[]),'--resources',resources,...(fresh?[]:['--managed']),...(paused?['--paused']:[]),...(profileId?['--profile-id',profileId]:[]),...(sharedDesktop?['--shared-desktop-development',...sourceArgs]:[]),...(cliSetup?['--cli-setup']:[]),...(accountsOnly?['--accounts-only']:[]),...(existingVmCpus?['--existing-vm-cpus',existingVmCpus]:[]),...(miniComputer?[miniComputer]:[]),...(newComputer?['--new-mini-computer']:[]),...(background?['--background','--duration-ms',String(duration)]:[]),...(capture?['--capture-setup']:[]),...(resume?['--resume-mini-computer']:[]),...(inspectEngineControl?['--inspect-openvmm-control']:[]),...(inspectNativeTabs?['--inspect-native-tabs']:[]),...(inspectProduct?['--inspect-product']:[]),...(inspectReply?['--inspect-chat-reply']:[]),...(inspectToolReply?['--inspect-tool-reply']:[]),...(inspectDesktopUi?['--inspect-desktop-ui']:[]),...(refreshApplication?['--refresh-development-application']:[]),...(inspectStability?['--inspect-connection-stability']:[]),...(inspectReconnect?['--inspect-reconnect']:[]),...((showHost||process.platform==='win32')?['--show-host']:[]),...(setupArgument?[setupArgument]:[]),...(accountCopyArgument?[accountCopyArgument]:[])]
 if(process.platform==='win32'&&!openVmm){try{await require('./windows-store-development.cjs').launchWindowsStoreDevelopment(electron,root,nativeArgs,{shouldStop:()=>ownerStopRequested,adoptFrom});}finally{process.removeListener('message',ownerStop);esbuild.stop();}return;}
 const child=spawn(electron,nativeArgs,{stdio:['inherit','inherit','inherit','ipc'],env,windowsHide:background});
 const stopFile=path.join(output,'openvmm-stop.json');
 const stopTimer=openVmm?setInterval(()=>{if(!fs.existsSync(stopFile))return;try{const st=fs.lstatSync(stopFile);if(!st.isFile()||st.isSymbolicLink()||st.nlink!==1||st.size>256)return;const v=JSON.parse(fs.readFileSync(stopFile,'utf8'));if(Object.keys(v).join(',')!=='kind'||v.kind!=='aglit-openvmm-development-quit-v1')return;fs.unlinkSync(stopFile);if(child.connected)child.send({kind:'aglit-host-development-quit-v1'},()=>{});}catch{}},500):undefined;
 if(stopTimer)child.once('exit',()=>clearInterval(stopTimer));
 for(const signal of ['SIGINT','SIGTERM'])process.once(signal,()=>{if(process.platform==='win32'){if(child.connected)child.send({kind:'aglit-host-development-quit-v1'},()=>{});}else child.kill(signal);});
 child.once('exit',code=>{esbuild.stop();process.exitCode=code??1;});
})().catch(async error=>{process.removeListener('message',ownerStop);await developmentCompiler?.stop();if(process.connected)process.disconnect();console.error(error.message);process.exitCode=1;});

}
