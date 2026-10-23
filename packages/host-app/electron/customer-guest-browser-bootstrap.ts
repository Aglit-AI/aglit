/// <reference path="./customer-python-source.d.ts" />
import managedChromeBootstrap from '../../../scripts/deploy/install-managed-chrome-file-url-policy.sh';

/** The same official Store policy and managed source as managed Mac deploys. */
export const customerGuestBrowserBootstrapSource = String.raw`
function prepareCustomerGuestBrowser(chromeApp, launch=true) {
 const fs=require('node:fs'),os=require('node:os'),path=require('node:path'),cp=require('node:child_process');
 const run=(exe,args)=>{const r=cp.spawnSync(exe,args,{encoding:'utf8',maxBuffer:1024*1024,env:{HOME:os.homedir(),PATH:'/usr/bin:/bin:/usr/sbin:/sbin'}});if(r.error||r.status!==0)throw Error('Automatic guest browser setup failed');return r.stdout.trim()};
 if(process.platform!=='darwin'||process.getuid()!==501||!/^VirtualMac[0-9,]+$/.test(run('/usr/sbin/sysctl',['-n','hw.model'])))throw Error('Original customer VM required');
 const profile=path.join(os.homedir(),'Library/Application Support/Aglit Customer Guest/profile');
 const fd=fs.openSync(path.join(profile,'native-local-owner.json'),fs.constants.O_RDONLY|fs.constants.O_NOFOLLOW);
 try{const st=fs.fstatSync(fd);if(!st.isFile()||st.uid!==501||st.nlink!==1||(st.mode&0o777)!==0o600||st.size<1||st.size>4096)throw Error('Original customer VM required');const owner=JSON.parse(fs.readFileSync(fd,'utf8'));if(owner.kind!=='customer-local-guest-owner-v1'||owner.guestUid!==501)throw Error('Original customer VM required');}finally{fs.closeSync(fd)}
 const result=cp.spawnSync('/bin/bash',['-s','--','--native-codex-only'],{input:${JSON.stringify(managedChromeBootstrap)},encoding:'utf8',maxBuffer:1024*1024,env:{HOME:os.homedir(),PATH:'/usr/bin:/bin:/usr/sbin:/sbin'}});
 if(result.error||result.status!==0)throw Error('Automatic guest browser setup failed');
 const receipt=JSON.parse(result.stdout.trim());
 if(receipt.nativeCodexPolicyInstalled!==true||receipt.browserAcceptanceRequired!==true)throw Error('Automatic guest browser policy unavailable');
 // Policy is prepared before first login completes, but Chrome must not cache
 // that login's incomplete managed-preference state on its first launch.
 if(!launch)return {extensionId:'hehggadaopoacecdllhhajmbjkdcmajg',installation:'automatic-store-policy',launch:'deferred'};
 const assistant='/System/Library/CoreServices/Setup Assistant.app';
 if(run('/bin/ps',['-ww','-axo','comm=']).split('\n').some(command=>command.trim().startsWith(assistant+'/Contents/MacOS/'))){
  run('/usr/bin/codesign',['--verify','--strict','-R','=identifier "com.apple.SetupAssistant" and anchor apple',assistant]);
  return {extensionId:'hehggadaopoacecdllhhajmbjkdcmajg',installation:'automatic-store-policy',launch:'deferred'};
 }
 const allowed=[path.join(os.homedir(),'Applications/Google Chrome.app'),'/Applications/Google Chrome.app'];
 if(!allowed.includes(chromeApp)||fs.realpathSync(chromeApp)!==chromeApp)throw Error('Original canonical guest browser required');
 run('/usr/bin/codesign',['--verify','--deep','--strict','-R','=identifier "com.google.Chrome" and anchor apple generic and certificate leaf[subject.OU] = "EQHXZ8M8AV"',chromeApp]);
 run('/usr/bin/open',['-g',chromeApp,'--args','--no-first-run','--no-default-browser-check']);
 return {extensionId:'hehggadaopoacecdllhhajmbjkdcmajg',installation:'automatic-store-policy',launch:'requested'};
}
`;
