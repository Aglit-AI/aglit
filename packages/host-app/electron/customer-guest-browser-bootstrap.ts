/** Fixed official Chrome extension setup, inside the enrolled customer VM only.
 * Reuses the mandatory Store policy from bootstrap-remote-mac-vm.sh. Never
 * edits browser preferences, provider accounts or macOS privacy databases.
 */
export const customerGuestBrowserBootstrapSource = String.raw`
function prepareCustomerGuestBrowser(chromeApp) {
 const fs=require('node:fs'),os=require('node:os'),path=require('node:path'),cp=require('node:child_process');
 const run=(exe,args)=>{const r=cp.spawnSync(exe,args,{encoding:'utf8',maxBuffer:1024*1024,env:{HOME:os.homedir(),PATH:'/usr/bin:/bin:/usr/sbin:/sbin'}});if(r.error||r.status!==0)throw Error('Automatic guest browser setup failed');return r.stdout.trim()};
 if(process.platform!=='darwin'||process.getuid()!==501||!/^VirtualMac[0-9,]+$/.test(run('/usr/sbin/sysctl',['-n','hw.model'])))throw Error('Original customer VM required');
 const profile=path.join(os.homedir(),'Library/Application Support/Aglit Customer Guest/profile');
 const fd=fs.openSync(path.join(profile,'native-local-owner.json'),fs.constants.O_RDONLY|fs.constants.O_NOFOLLOW);
 try{const st=fs.fstatSync(fd);if(!st.isFile()||st.uid!==501||st.nlink!==1||(st.mode&0o777)!==0o600||st.size<1||st.size>4096)throw Error('Original customer VM required');const owner=JSON.parse(fs.readFileSync(fd,'utf8'));if(owner.kind!=='customer-local-guest-owner-v1'||owner.guestUid!==501)throw Error('Original customer VM required');}finally{fs.closeSync(fd)}
 const parent='/Library/Managed Preferences',id='hehggadaopoacecdllhhajmbjkdcmajg';
 const expected={installation_mode:'force_installed',update_url:'https://clients2.google.com/service/update2/crx'};
 const rootRun=args=>run('/usr/bin/sudo',['-n',...args]);
 let changed=false;
 for(const directory of [parent,parent+'/admin']){
  for(const item of ['/Library',parent,directory])if(fs.existsSync(item)){const st=fs.lstatSync(item);if(!st.isDirectory()||st.isSymbolicLink()||st.uid!==0||(st.mode&0o022))throw Error('Original guest policy directory required');}
  rootRun(['/usr/bin/install','-d','-m','755',directory]);
  const policy=directory+'/com.google.Chrome.plist';
  if(!fs.existsSync(policy)){rootRun(['/usr/bin/plutil','-create','xml1',policy]);changed=true;}
  const st=fs.lstatSync(policy);if(!st.isFile()||st.isSymbolicLink()||st.uid!==0||st.nlink!==1||(st.mode&0o022)||st.size>1024*1024)throw Error('Original guest policy required');
  const read=()=>JSON.parse(rootRun(['/usr/bin/plutil','-convert','json','-o','-',policy]));
  const value=read(),settings=value.ExtensionSettings??{},force=value.ExtensionInstallForcelist??[];
  if(!settings||typeof settings!=='object'||Array.isArray(settings)||!Array.isArray(force)||force.some(item=>typeof item!=='string'))throw Error('Original guest browser settings required');
  if(!settings[id]&&settings['*']?.installation_mode==='blocked')throw Error('Explicit guest extension restriction is preserved');
  if(settings[id]&&(settings[id].installation_mode!==expected.installation_mode||settings[id].update_url!==expected.update_url))throw Error('Existing guest browser policy is preserved');
  if(!settings[id]){
   if(!value.ExtensionSettings)rootRun(['/usr/bin/plutil','-insert','ExtensionSettings','-json','{}',policy]);
   rootRun(['/usr/bin/plutil','-insert','ExtensionSettings.'+id,'-json',JSON.stringify(expected),policy]);changed=true;
  }
  const entry=id+';'+expected.update_url;
  if(force.some(item=>item.split(';')[0]===id&&item!==entry))throw Error('Existing guest extension source is preserved');
  if(!force.includes(entry)){rootRun(['/usr/bin/plutil',value.ExtensionInstallForcelist?'-replace':'-insert','ExtensionInstallForcelist','-json',JSON.stringify([...force,entry]),policy]);changed=true;}
  rootRun(['/bin/chmod','644',policy]);
  const actual=read();if(actual.ExtensionSettings?.[id]?.installation_mode!==expected.installation_mode||actual.ExtensionSettings[id].update_url!==expected.update_url||!actual.ExtensionInstallForcelist?.includes(entry))throw Error('Automatic guest browser policy unavailable');
 }
 if(changed)for(const args of [['-u','admin','cfprefsd'],['-u','root','cfprefsd']]){
  const r=cp.spawnSync('/usr/bin/sudo',['-n','/usr/bin/killall',...args],{encoding:'utf8',maxBuffer:4096});
  if(r.error||![0,1].includes(r.status))throw Error('Guest browser policy refresh failed');
 }
 run('/usr/bin/open',['-g',chromeApp,'--args','--no-first-run','--no-default-browser-check']);
 return {extensionId:id,installation:'automatic-store-policy'};
}
`;
