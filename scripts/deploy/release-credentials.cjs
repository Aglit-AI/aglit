'use strict';
const fs=require('node:fs'),os=require('node:os'),path=require('node:path');
const names=Object.freeze([
  'AGLIT_MANAGED_MAC_CODE_SIGN_KEYCHAIN',
  'AGLIT_MANAGED_MAC_CODE_SIGN_KEYCHAIN_PASSWORD',
  'AGLIT_MANAGED_MAC_LOGIN_KEYCHAIN_PASSWORD',
]);
const unavailable=()=>Error('Private release credential file is unavailable; require an owned, unchanged 0600 file with supported keys.');
function loadReleaseCredentials(){
  const explicit=process.env.AGLIT_RELEASE_CREDENTIALS_FILE;
  const file=explicit||path.join(os.homedir(),'.config/aglit/release-credentials.env');
  if(!path.isAbsolute(file)||path.resolve(file)!==file)throw unavailable();
  let before;
  try{before=fs.lstatSync(file)}catch(error){if(!explicit&&error.code==='ENOENT')return Object.freeze({});throw unavailable()}
  const stamp=s=>[s.dev,s.ino,s.uid,s.mode,s.nlink,s.size,s.mtimeMs,s.ctimeMs].join(':');
  if(!before.isFile()||before.isSymbolicLink()||before.uid!==process.getuid?.()||(before.mode&0o077)||before.nlink!==1||before.size>16384||fs.realpathSync(file)!==file)throw unavailable();
  let fd;
  try{
    fd=fs.openSync(file,fs.constants.O_RDONLY|fs.constants.O_NOFOLLOW|fs.constants.O_NONBLOCK);
    if(stamp(fs.fstatSync(fd))!==stamp(before))throw unavailable();
    const bytes=fs.readFileSync(fd),result=Object.create(null);
    try{
      if(bytes.length!==before.size||stamp(fs.fstatSync(fd))!==stamp(before)||stamp(fs.lstatSync(file))!==stamp(before))throw unavailable();
      for(const line of bytes.toString('utf8').split(/\r?\n/)){
        if(!line.trim()||line.trimStart().startsWith('#'))continue;
        const match=/^([A-Z][A-Z0-9_]*)=(".*")$/.exec(line);
        if(!match||!names.includes(match[1])||Object.hasOwn(result,match[1]))throw unavailable();
        const value=JSON.parse(match[2]);if(typeof value!=='string'||/[\x00-\x1f\x7f]/.test(value)||value.length>4096)throw unavailable();
        result[match[1]]=value;
      }
      return Object.freeze(result);
    }finally{bytes.fill(0)}
  }catch{throw unavailable()}finally{if(fd!==undefined)fs.closeSync(fd)}
}
module.exports={loadReleaseCredentials,names};
if(require.main===module){
  try{
    if(process.argv.length!==3||!['--check','--unlock-signing'].includes(process.argv[2]))throw Error('Use --check or --unlock-signing.');
    const values=loadReleaseCredentials();
    if(process.argv[2]==='--unlock-signing')require('./macos-signing-keychain.cjs').prepareManagedMacSigningKeychain();
    else console.log(JSON.stringify({configuredKeys:names.filter(name=>!!values[name]),valuesPrinted:false}));
  }catch{console.error('Release credentials could not be used. Check the private file and existing keychain; credentials were not printed.');process.exitCode=1}
}
