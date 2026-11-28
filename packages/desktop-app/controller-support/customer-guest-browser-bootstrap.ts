/// <reference path="./customer-python-source.d.ts" />
import managedChromeBootstrap from '../../../scripts/deploy/install-managed-chrome-file-url-policy.sh';

export const customerGuestBrowserPhases = ['owner','policy','receipt','first-run','launch'] as const;
export const customerGuestBrowserPolicyPhases = ['preflight','policy-paths','managed-source','policy-write','managed-write','managed-refresh','preference-refresh','source-continuity','effective-read','effective-sync','effective-value','effective-forced','effective-format','effective-mismatch','transport'] as const;
export const customerGuestBrowserPolicyReasons = ['validation','command','timeout','not-ready','missing','not-mandatory'] as const;

/** Host initializes Chrome; Desktop owns the combined Aglit extension and its readiness. */
export const customerGuestBrowserBootstrapSource = String.raw`
function prepareCustomerGuestBrowser(chromeApp, launch=true) {
 let browserPhase='owner';
 try {
 const fs=require('node:fs'),os=require('node:os'),path=require('node:path'),cp=require('node:child_process');
 const run=(exe,args)=>{const r=cp.spawnSync(exe,args,{encoding:'utf8',maxBuffer:1024*1024,env:{HOME:os.homedir(),PATH:'/usr/bin:/bin:/usr/sbin:/sbin'}});if(r.error||r.status!==0)throw Error('Automatic guest browser setup failed');return r.stdout.trim()};
 if(process.platform!=='darwin'||process.getuid()!==501||!/^VirtualMac[0-9,]+$/.test(run('/usr/sbin/sysctl',['-n','hw.model'])))throw Error('Original customer VM required');
 const profile=path.join(os.homedir(),'Library/Application Support/Aglit Customer Guest/profile');
 const fd=fs.openSync(path.join(profile,'native-local-owner.json'),fs.constants.O_RDONLY|fs.constants.O_NOFOLLOW);
 try{const st=fs.fstatSync(fd);if(!st.isFile()||st.uid!==501||st.nlink!==1||(st.mode&0o777)!==0o600||st.size<1||st.size>4096)throw Error('Original customer VM required');const owner=JSON.parse(fs.readFileSync(fd,'utf8'));if(owner.kind!=='customer-local-guest-owner-v1'||owner.guestUid!==501)throw Error('Original customer VM required');}finally{fs.closeSync(fd)}
 browserPhase='policy';
 const result=cp.spawnSync('/bin/bash',['-s','--','--aglit-only'],{input:${JSON.stringify(managedChromeBootstrap)},encoding:'utf8',maxBuffer:1024*1024,env:{HOME:os.homedir(),PATH:'/usr/bin:/bin:/usr/sbin:/sbin'}});
 if(result.error||result.status!==0){
  const error=Error('Automatic guest browser setup failed');error.nativeCommand='bash';error.nativeStatus=result.status;error.timedOut=result.error?.code==='ETIMEDOUT';
  for(const line of String(result.stderr??'').slice(0,4096).split('\n'))try{
   const failure=JSON.parse(line);
   if(failure&&Object.keys(failure).sort().join(',')==='kind,phase,reason,status'&&failure.kind==='aglit-chrome-policy-failed-v1'&&
      ${JSON.stringify(customerGuestBrowserPolicyPhases)}.includes(failure.phase)&&${JSON.stringify(customerGuestBrowserPolicyReasons)}.includes(failure.reason)&&
      (failure.status===null||Number.isSafeInteger(failure.status))){error.browserPolicyPhase=failure.phase;error.browserPolicyReason=failure.reason;}
  }catch{}
  throw error;
 }
 browserPhase='receipt';
 const receipt=JSON.parse(result.stdout.trim());
 if(receipt.aglitStorePolicyInstalled!==true||receipt.browserAcceptanceRequired!==true)throw Error('Automatic guest browser policy unavailable');
 browserPhase='first-run';
 // --no-first-run suppresses only this launch; Chromium deliberately does not
 // create its sentinel in that mode. Login restoration otherwise shows Welcome
 // before Chrome can consume the automatic extension policy.
 const home=os.homedir();
 const homeInfo=fs.lstatSync(home);
 if(fs.realpathSync(home)!==home||!homeInfo.isDirectory()||homeInfo.isSymbolicLink()||homeInfo.uid!==501||(homeInfo.mode&0o022))throw Error('Original guest browser home required');
 let browserRoot=home;
 for(const segment of ['Library','Application Support','Google','Chrome']){
  browserRoot=path.join(browserRoot,segment);
  try{fs.mkdirSync(browserRoot,{mode:0o700});}catch(error){if(error.code!=='EEXIST')throw error;}
  const info=fs.lstatSync(browserRoot);
  if(!info.isDirectory()||info.isSymbolicLink()||info.uid!==501||(info.mode&0o022))throw Error('Original guest browser directory required');
 }
 const rootInfo=fs.lstatSync(browserRoot);
 if(rootInfo.mode&0o077)throw Error('Private guest browser directory required');
 const sentinel=path.join(browserRoot,'First Run');
 let sentinelFd;
 try{sentinelFd=fs.openSync(sentinel,fs.constants.O_WRONLY|fs.constants.O_CREAT|fs.constants.O_EXCL|fs.constants.O_NOFOLLOW,0o600);fs.fsyncSync(sentinelFd);}
 catch(error){if(error.code!=='EEXIST')throw error;}
 finally{if(sentinelFd!==undefined)fs.closeSync(sentinelFd);}
 const sentinelInfo=fs.lstatSync(sentinel),currentRoot=fs.lstatSync(browserRoot);
 if(!sentinelInfo.isFile()||sentinelInfo.isSymbolicLink()||sentinelInfo.uid!==501||sentinelInfo.nlink!==1||(sentinelInfo.mode&0o022)||
    currentRoot.dev!==rootInfo.dev||currentRoot.ino!==rootInfo.ino)throw Error('Original guest browser first-run marker required');
 // Policy is prepared before first login completes, but Chrome must not cache
 // that login's incomplete managed-preference state on its first launch.
 if(!launch)return {extensionId:'bbobmchijgohbkajmidhccpdgmdfinno',installation:'automatic-aglit-store-policy',launch:'deferred'};
 browserPhase='launch';
 const assistant='/System/Library/CoreServices/Setup Assistant.app';
 if(run('/bin/ps',['-ww','-axo','comm=']).split('\n').some(command=>command.trim().startsWith(assistant+'/Contents/MacOS/'))){
  run('/usr/bin/codesign',['--verify','--strict','-R','=identifier "com.apple.SetupAssistant" and anchor apple',assistant]);
  return {extensionId:'bbobmchijgohbkajmidhccpdgmdfinno',installation:'automatic-aglit-store-policy',launch:'deferred'};
 }
 const allowed=[path.join(os.homedir(),'Applications/Google Chrome.app'),'/Applications/Google Chrome.app'];
 if(!allowed.includes(chromeApp)||fs.realpathSync(chromeApp)!==chromeApp)throw Error('Original canonical guest browser required');
 run('/usr/bin/codesign',['--verify','--deep','--strict','-R','=identifier "com.google.Chrome" and anchor apple generic and certificate leaf[subject.OU] = "EQHXZ8M8AV"',chromeApp]);
 run('/usr/bin/open',['-g',chromeApp,'--args','--no-first-run','--no-default-browser-check']);
 return {extensionId:'bbobmchijgohbkajmidhccpdgmdfinno',installation:'automatic-aglit-store-policy',launch:'requested'};
 }catch(error){error.browserPhase=browserPhase;throw error;}
}
`;
