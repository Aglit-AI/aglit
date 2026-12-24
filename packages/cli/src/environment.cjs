"use strict";
const fs=require('node:fs'),path=require('node:path');
// Closed native package identity contract; mirrors shared/desktop-environment.cjs.
const identities=Object.freeze({
 dev:Object.freeze({version:2,apiPort:59417,environment:'dev',appId:'ai.aglit.desktop.dev',productName:'Aglit Computer Use (Dev)',profileName:'Aglit AI (Dev)',scheme:'aglit-ai-dev',appOrigin:'https://dev.aglit.ai',webauthnHost:'com.aglit.desktop_webauthn.dev',browserHost:'ai.aglit.browser_use.dev'}),
 staging:Object.freeze({version:2,apiPort:59517,environment:'staging',appId:'ai.aglit.desktop.staging',productName:'Aglit Computer Use (Staging)',profileName:'Aglit AI (Staging)',scheme:'aglit-ai-staging',appOrigin:'https://staging.aglit.ai',webauthnHost:'com.aglit.desktop_webauthn.staging',browserHost:'ai.aglit.browser_use.staging'})
});
function current(name=process.env.AGLIT_CLI_ENVIRONMENT||'production'){
 if(!['production','dev','staging'].includes(name))throw Error('CLI environment must be production, dev or staging');
 return Object.freeze({name,identity:identities[name]||null,rootName:name==='production'?'Aglit Computer Use':'Aglit Computer Use ('+(name==='dev'?'Dev':'Staging')+')',profileName:name==='production'?'profile':identities[name].profileName,productName:name==='production'?'Aglit AI':identities[name].productName,appId:name==='production'?'ai.aglit.desktop':identities[name].appId});
}
const windowsProductionRootName = 'Aglit Computer Use Runtime';
function statIfPresent(file) {
 try { return fs.lstatSync(file); } catch (error) {
  if (error.code !== 'ENOENT') throw error;
 }
}
function isCanonicalDirectory(directory, stat) {
 return stat.isDirectory() && !stat.isSymbolicLink() && fs.realpathSync(directory).toLowerCase() === directory.toLowerCase();
}
function hasInstallationMarker(root) {
 return ['installation.json', 'installation-attempt.json'].some(name => statIfPresent(path.join(root, name)));
}
function installationRoot(base, name, platform = process.platform) {
 const legacy = path.join(base, current(name).rootName);
 if (platform !== 'win32' || name !== 'production') return legacy;
 const separate = path.join(base, windowsProductionRootName);
 const separateStat = statIfPresent(separate);
 if (separateStat && !isCanonicalDirectory(separate, separateStat)) throw Error('Canonical Windows Computer Use runtime directory required');
 const legacyStat = statIfPresent(legacy);
 if (!legacyStat) return separate;
 if (!isCanonicalDirectory(legacy, legacyStat)) return legacy;
 const legacyMarked = hasInstallationMarker(legacy);
 const separateMarked = hasInstallationMarker(separate);
 if (legacyMarked && separateMarked) throw Error('Multiple Windows Computer Use installations were preserved');
 if (separateMarked) return separate;
 if (legacyMarked) return legacy;
 const entries = fs.readdirSync(legacy, {withFileTypes:true});
 if (entries.length !== 1 || entries[0].name !== 'native-devices' || !entries[0].isDirectory()) return legacy;
 const identities = path.join(legacy, 'native-devices');
 if (fs.realpathSync(identities).toLowerCase() !== identities.toLowerCase()) return legacy;
 const records = fs.readdirSync(identities, {withFileTypes:true});
 return records.every(record => record.isFile() && /^[a-f0-9]{64}\.json(?:\.[a-f0-9-]{36})?$/.test(record.name)) ? separate : legacy;
}
function configure(selected){
 // npm changes the public bin name, not process.argv[1] (which still names aglit.cjs).
 // Resolve the default from that package's own manifest before selecting a profile.
 if(selected===undefined&&!process.env.AGLIT_CLI_ENVIRONMENT){
  const manifest=JSON.parse(fs.readFileSync(path.join(__dirname,'../package.json'),'utf8'));
  if(Object.hasOwn(manifest.bin||{},'aglit-staging')){
   if(Object.keys(manifest.bin).length!==1||manifest.bin['aglit-staging']!=='bin/aglit.cjs')throw Error('Staging CLI launcher metadata differs');
   selected='staging';
  }
 }
 if(selected!==undefined){
  if(!['production','dev','staging'].includes(selected))throw Error('CLI environment must be production, dev or staging');
  if(process.env.AGLIT_CLI_ENVIRONMENT&&process.env.AGLIT_CLI_ENVIRONMENT!==selected)throw Error('CLI environment conflicts with its launcher');
  process.env.AGLIT_CLI_ENVIRONMENT=selected;
 }
 return current();
}
function assertDescriptor(value){
 const expected=current().identity;
 if(!expected){if(value!==undefined)throw Error('Production CLI cannot adopt a scoped Desktop runtime');return;}
 if(!value||Object.keys(value).length!==Object.keys(expected).length||Object.keys(expected).some(k=>value[k]!==expected[k]))throw Error('A published '+current().name+' Desktop identity is required; other environments were preserved');
}
function packageMetadata(resources){
 const archive=path.join(resources,'app.asar');
 if(!fs.existsSync(archive))return JSON.parse(fs.readFileSync(path.join(resources,'app/package.json'),'utf8'));
 const stat=fs.lstatSync(archive);if(!stat.isFile()||stat.isSymbolicLink()||fs.realpathSync(archive)!==archive)throw Error('Regular packaged Desktop metadata required');
 const fd=fs.openSync(archive,fs.constants.O_RDONLY|(fs.constants.O_NOFOLLOW||0));
 try{
  const prefix=Buffer.alloc(16);if(fs.readSync(fd,prefix,0,16,0)!==16||prefix.readUInt32LE(0)!==4)throw Error('Invalid Desktop archive header');
  const headerSize=prefix.readUInt32LE(4),jsonSize=prefix.readUInt32LE(12);if(headerSize<8||headerSize>16*1024*1024||jsonSize<2||jsonSize>headerSize-8)throw Error('Bounded Desktop archive header required');
  const header=Buffer.alloc(jsonSize);if(fs.readSync(fd,header,0,jsonSize,16)!==jsonSize)throw Error('Incomplete Desktop archive header');
  const entry=JSON.parse(header.toString('utf8')).files?.['package.json'];
  if(!entry||entry.link!==undefined||entry.unpacked||!Number.isSafeInteger(entry.size)||entry.size<2||entry.size>65536||!/^\d+$/.test(entry.offset||''))throw Error('Bounded packaged Desktop identity required');
  const offset=8+headerSize+Number(entry.offset);if(!Number.isSafeInteger(offset)||offset+entry.size>stat.size)throw Error('Desktop package metadata exceeds archive');
  const bytes=Buffer.alloc(entry.size);if(fs.readSync(fd,bytes,0,entry.size,offset)!==entry.size)throw Error('Incomplete Desktop package metadata');
  return JSON.parse(bytes.toString('utf8'));
 }finally{fs.closeSync(fd);}
}
// Published Desktop runtime platforms (process.platform + '-' + process.arch).
const runtimePlatforms=Object.freeze(['darwin-arm64','darwin-x64','win32-x64','linux-x64','linux-arm64']);
function runtimeCoordinate(version, platform) {
 const match = /^(\d+\.\d+\.\d+)-runtime\.(darwin-arm64|darwin-x64|win32-x64|linux-x64|linux-arm64)(?:\.environment-(dev|staging))?(?:\.staging\.[a-f0-9]{12})?$/.exec(version || '');
 if(!match || match[2]!==platform || (match[3] || 'production')!==current().name)
  throw Error('Runtime npm version does not match this platform and environment');
 return match[1];
}
function runtimePin(manifest, platform) {
 let pins;
 if(current().name==='production') pins=manifest.aglitDesktopRuntimeVersions;
 else {
  if(manifest.aglitDesktopRuntimeEnvironmentsVersion!==1) throw Error('Published CLI lacks environment-specific runtime pins; existing profiles were preserved');
  pins=manifest.aglitDesktopRuntimeEnvironments?.[current().name];
 }
 if(!pins || typeof pins!=='object' || Array.isArray(pins) || typeof pins[platform]!=='string')
  throw Error('Published CLI has no compatible runtime for this environment; existing profiles were preserved');
 runtimeCoordinate(pins[platform],platform);
 return pins[platform];
}
function stagingPrivateOrigin(environment,value){
 if(environment!=='staging'||!value)return undefined;
 const origin=new URL(value);
 if(origin.protocol!=='https:'||!/^[a-z0-9-]+\.[a-z0-9-]+\.ts\.net$/.test(origin.hostname)||
    origin.username||origin.password||origin.pathname!=='/'||origin.search||origin.hash)
  throw Error('Staging private transport requires an exact HTTPS Tailscale origin');
 return origin.origin;
}
module.exports={runtimePlatforms,current,configure,installationRoot,windowsProductionRootName,assertDescriptor,packageMetadata,runtimeCoordinate,runtimePin,stagingPrivateOrigin,runtimeEnvironmentVersion:1};
